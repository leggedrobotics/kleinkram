import { FileState } from '@kleinkram/shared';
import { DeepPartial, EntityManager, IsNull, Not } from 'typeorm';
import { recomputeRecordingRangeOfFiles } from '../../services/mission-recording-range';
import { FileVersionEntity } from './file-version.entity';
import { VersionConflictError } from './file-version.transitions';
import { FileEntity } from './file.entity';

/**
 * Builds a file together with its first version, to be stored with
 * {@link insertFile}.
 *
 * Use it instead of `repository.create()`, which copies mapped columns only
 * and would silently drop everything that lives on the version (size, state,
 * type, hash, ...).
 */
export const buildFile = (values: DeepPartial<FileEntity>): FileEntity => {
    const file = new FileEntity();
    // first, so that the first version gets the same uuid
    if (values.uuid !== undefined) file.uuid = values.uuid;
    return Object.assign(file, values);
};

/** Thrown when a file is to be added to a mission that was deleted. */
export class MissionDeletedError extends VersionConflictError {}

/**
 * Locks the mission against deletion until the transaction ends. A key share
 * lock is what the reference from a new file takes anyway; unlike the
 * reference, it also makes sure the mission is not deleted.
 */
export const lockLiveMission = async (
    manager: EntityManager,
    missionUuid: string,
): Promise<void> => {
    const rows: unknown[] = await manager.query(
        `SELECT 1 FROM "mission"
         WHERE "uuid" = $1 AND "deletedAt" IS NULL
         FOR KEY SHARE`,
        [missionUuid],
    );
    if (rows.length === 0) {
        throw new MissionDeletedError('The mission was deleted');
    }
};

/**
 * Inserts a new file and its first version. The rows point at each other, an
 * order TypeORM cannot work out on its own, so `save()` cannot do this.
 */
export const insertFile = async (
    manager: EntityManager,
    file: FileEntity,
): Promise<FileEntity> => {
    const version = file.activeVersion;
    if (!version) throw new Error(`File ${file.filename} has no content`);
    file.linkActiveVersion();
    version.author ??= file.creator ?? null;

    await manager.transaction(async (transaction) => {
        // Callers load the mission long before, a worker even before it
        // converts a whole recording.
        if (file.mission) await lockLiveMission(transaction, file.mission.uuid);
        // the reference to the version is only checked on commit
        file.activeVersion = undefined;
        try {
            await transaction.save(FileEntity, file);
        } finally {
            file.activeVersion = version;
        }
        await transaction.save(FileVersionEntity, version);
    });
    return file;
};

/**
 * Persists what was read from the content of `file` - size, hash, dates, state
 * - to the version it was read from, and nothing else.
 *
 * Ingestion jobs hold on to a `FileEntity` for as long as it takes to read the
 * object out of storage. Saving that entity, or the whole version, would write
 * back everything it was loaded with and undo what happened in the meantime:
 * a newer version, a deletion, the retention of the version.
 */
export const saveVersionContent = async (
    manager: EntityManager,
    file: FileEntity,
): Promise<void> => {
    const version = file.activeVersion;
    if (!version) {
        throw new Error(
            `File ${file.uuid} has no version to save the result to`,
        );
    }
    await manager.update(
        FileVersionEntity,
        {
            uuid: version.uuid,
            deletedAt: IsNull(),
            // a canceled upload stays canceled
            state: Not(FileState.CANCELED),
        },
        {
            date: version.date,
            size: version.size,
            state: version.state,
            stateComment: version.stateComment ?? null,
            topicStatsVersion: version.topicStatsVersion,
            attachmentIndexVersion: version.attachmentIndexVersion,
            unindexedAttachmentCount: version.unindexedAttachmentCount ?? null,
            ...(version.hash === undefined ? {} : { hash: version.hash }),
            ...(version.recordingStartDate === undefined
                ? {}
                : { recordingStartDate: version.recordingStartDate }),
            ...(version.recordingEndDate === undefined
                ? {}
                : { recordingEndDate: version.recordingEndDate }),
            ...(version.recordingDurationSeconds === undefined
                ? {}
                : {
                      recordingDurationSeconds:
                          version.recordingDurationSeconds,
                  }),
        },
    );
    if (
        version.recordingStartDate !== undefined ||
        version.recordingEndDate !== undefined
    ) {
        await recomputeRecordingRangeOfFiles(manager, [file.uuid]);
    }
};

/**
 * The uuid of the file a uuid belongs to, which may be the uuid of the file
 * itself or of any of its versions. An unknown uuid is returned as is.
 */
export const resolveFileUuid = async (
    manager: EntityManager,
    uuid: string,
): Promise<string> => {
    const version = await manager.findOne(FileVersionEntity, {
        where: { uuid },
        select: { uuid: true, fileUuid: true },
    });
    return version?.fileUuid ?? uuid;
};

/**
 * Points a loaded file at one of its versions, in memory only: the getters of
 * the file and its storage uuid then describe that version. Persist results
 * with {@link saveVersionContent}; saving the file would activate the version.
 */
export const viewVersion = (
    file: FileEntity,
    version: FileVersionEntity,
): FileEntity => {
    file.activeVersion = version;
    file.activeVersionUuid = version.uuid;
    return file;
};

/**
 * Loads a file as of one version. `versionUuid` is what uploads and ingestion
 * jobs are keyed by, so a job keeps working on the bytes it was queued for
 * when a newer version is uploaded in the meantime.
 */
export const findFileOfVersion = async (
    manager: EntityManager,
    versionUuid: string,
): Promise<FileEntity | null> => {
    const version = await manager.findOne(FileVersionEntity, {
        where: { uuid: versionUuid },
    });
    if (!version) return null;

    const file = await manager.findOne(FileEntity, {
        where: { uuid: version.fileUuid },
        relations: { mission: { project: true }, creator: true },
    });
    return file ? viewVersion(file, version) : null;
};

/** States of a version nobody confirmed the content of. */
const UNCONFIRMED_STATES = new Set([
    FileState.UPLOADING,
    FileState.CONVERTING,
    FileState.CANCELED,
]);

/** Whether the content of a version is final, whatever its quality. */
export const isConfirmed = (version: FileVersionEntity): boolean =>
    !UNCONFIRMED_STATES.has(version.state);
