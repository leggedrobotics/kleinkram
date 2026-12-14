import {
    DELETED_OBJECT_GRACE_DAYS,
    FileOrigin,
    FileState,
    FileType,
    VERSION_RETENTION_DAYS,
} from '@kleinkram/shared';
import { EntityManager, In, IsNull } from 'typeorm';
import { recomputeRecordingRangeOfFiles } from '../../services/mission-recording-range';
import { TopicEntity } from '../topic/topic.entity';
import { UserEntity } from '../user/user.entity';
import { FileVersionEntity } from './file-version.entity';

/**
 * Every change of which version of a file is current, and of whether a version
 * exists at all, happens here. Each of them locks the file first and only
 * applies to the state it expects, so that two of them never overlap.
 *
 * What they keep true:
 * - the current version belongs to the file, is not deleted and is confirmed
 *   (except for the first version of a file, which is current from the start)
 * - a newer version only becomes current once it was read successfully
 * - the current version and versions kept forever are never deleted on their
 *   own, only together with the file
 * - deleting never removes a stored object, it only sets when that may happen
 */

const DAY_MS = 24 * 60 * 60 * 1000;

export const daysFromNow = (days: number): Date =>
    new Date(Date.now() + days * DAY_MS);

/** Thrown when a transition does not apply (anymore). */
export class VersionConflictError extends Error {}

/**
 * Locks a file until the transaction ends. Not `FOR UPDATE`: that would also
 * block inserts that refer to the file, such as its audit events, which are
 * written on a connection of their own.
 *
 * @returns the uuid of its current version, undefined for a deleted file
 */
export const lockFile = async (
    manager: EntityManager,
    fileUuid: string,
): Promise<string | null | undefined> => {
    const rows: { activeVersionUuid: string | null }[] = await manager.query(
        `SELECT "activeVersionUuid" FROM "file_entity"
         WHERE "uuid" = $1 AND "deletedAt" IS NULL
         FOR NO KEY UPDATE`,
        [fileUuid],
    );
    return rows[0]?.activeVersionUuid;
};

const requireLock = async (
    manager: EntityManager,
    fileUuid: string,
): Promise<string | null> => {
    const current = await lockFile(manager, fileUuid);
    if (current === undefined) {
        throw new VersionConflictError('The file was deleted');
    }
    return current;
};

/** A copy of a topic for another version with the same content. */
export const copyTopic = (
    manager: EntityManager,
    topic: TopicEntity,
    fileVersionUuid: string,
): TopicEntity =>
    manager.create(TopicEntity, {
        name: topic.name,
        type: topic.type,
        ...(topic.nrMessages === undefined
            ? {}
            : { nrMessages: topic.nrMessages }),
        messageEncoding: topic.messageEncoding,
        frequency: topic.frequency,
        firstSeen: topic.firstSeen ?? null,
        lastSeen: topic.lastSeen ?? null,
        chunkCount: topic.chunkCount ?? null,
        coverage: topic.coverage ?? null,
        fileVersionUuid,
    });

/**
 * Copies the attachment index of a version to another version with the same
 * bytes, so the offsets stay valid.
 */
export const copyAttachmentIndex = async (
    manager: EntityManager,
    fromVersionUuid: string,
    toVersionUuid: string,
): Promise<void> => {
    await manager.query(
        `INSERT INTO mcap_attachment ("fileVersionUuid", ordinal, name, "mediaType", "recordOffset", "recordLength", "dataOffset", "dataSize", "logTime", "createTime")
         SELECT $2, ordinal, name, "mediaType", "recordOffset", "recordLength", "dataOffset", "dataSize", "logTime", "createTime"
         FROM mcap_attachment
         WHERE "fileVersionUuid" = $1 AND "deletedAt" IS NULL`,
        [fromVersionUuid, toVersionUuid],
    );
};

const setCurrent = async (
    manager: EntityManager,
    fileUuid: string,
    versionUuid: string,
): Promise<void> => {
    // the column is hidden from TypeORM updates on purpose
    await manager.query(
        `UPDATE "file_entity"
         SET "activeVersionUuid" = $2, "updatedAt" = now()
         WHERE "uuid" = $1`,
        [fileUuid, versionUuid],
    );
    await recomputeRecordingRangeOfFiles(manager, [fileUuid]);
};

export interface NewVersion {
    /** Of an object that is already stored, chosen by the database if unset. */
    uuid?: string;
    type: FileType;
    author?: UserEntity | null | undefined;
    origin?: FileOrigin;
    uploadedByAction?: boolean;
    state?: FileState;
}

/**
 * Adds a version whose content is still to come. Only one at a time, so that
 * the order of versions is the order they were uploaded in.
 */
export const reserveVersion = (
    manager: EntityManager,
    fileUuid: string,
    {
        uuid,
        type,
        author,
        origin = FileOrigin.UPLOAD,
        uploadedByAction = false,
        state = FileState.UPLOADING,
    }: NewVersion,
): Promise<FileVersionEntity> =>
    manager.transaction(async (transaction) => {
        await requireLock(transaction, fileUuid);
        const busy = await transaction.existsBy(FileVersionEntity, {
            fileUuid,
            state: In([FileState.UPLOADING, FileState.CONVERTING]),
        });
        if (busy) {
            throw new VersionConflictError(
                'An upload for this file is already in progress',
            );
        }
        const latest = await transaction.findOne(FileVersionEntity, {
            where: { fileUuid },
            order: { versionNumber: 'DESC' },
            withDeleted: true,
        });
        return transaction.save(
            FileVersionEntity,
            transaction.create(FileVersionEntity, {
                ...(uuid === undefined ? {} : { uuid }),
                fileUuid,
                versionNumber: (latest?.versionNumber ?? 0) + 1,
                date: new Date(),
                size: 0,
                type,
                state,
                origin,
                author: author ?? null,
                uploadedByAction,
            }),
        );
    });

/**
 * Records that the content of a version has arrived. It does not become
 * current yet, see {@link settleVersion}.
 *
 * @returns false if the upload was canceled or deleted
 */
export const confirmVersion = (
    manager: EntityManager,
    version: FileVersionEntity,
    content: { size: number; hash?: string },
): Promise<boolean> =>
    manager.transaction(async (transaction) => {
        if ((await lockFile(transaction, version.fileUuid)) === undefined) {
            return false;
        }
        const { affected } = await transaction.update(
            FileVersionEntity,
            {
                uuid: version.uuid,
                deletedAt: IsNull(),
                state: In([FileState.UPLOADING, FileState.ERROR]),
            },
            { ...content, state: FileState.OK, stateComment: null },
        );
        return affected === 1;
    });

/** Cancels an upload that is not confirmed. Anything else stays as it is. */
export const cancelVersion = (
    manager: EntityManager,
    version: FileVersionEntity,
): Promise<boolean> =>
    manager.transaction(async (transaction) => {
        const current = await lockFile(transaction, version.fileUuid);
        const { affected } = await transaction.update(
            FileVersionEntity,
            {
                uuid: version.uuid,
                state: FileState.UPLOADING,
                // a copy is no upload: its file could be reused by one, which
                // the copy would overwrite
                copySourceVersionUuid: IsNull(),
            },
            {
                state: FileState.CANCELED,
                // a file that was never uploaded is cleaned up as a whole
                ...(current === version.uuid
                    ? {}
                    : { deletedAt: new Date(), purgeAfter: new Date() }),
            },
        );
        if (affected === 1 && current === version.uuid) {
            await recomputeRecordingRangeOfFiles(transaction, [
                version.fileUuid,
            ]);
        }
        return affected === 1;
    });

/**
 * Called once a confirmed version was read: makes it the current one if it is
 * fine and newer than the current one. One that is not fine is left next to
 * the current one until it expires.
 *
 * @returns whether the version became current
 */
export const settleVersion = (
    manager: EntityManager,
    versionUuid: string,
): Promise<boolean> =>
    manager.transaction(async (transaction) => {
        const target = await transaction.findOneBy(FileVersionEntity, {
            uuid: versionUuid,
        });
        if (!target) return false;
        const currentUuid = await lockFile(transaction, target.fileUuid);
        if (currentUuid === undefined || currentUuid === versionUuid) {
            return false;
        }

        // read again under the lock
        const version = await transaction.findOneBy(FileVersionEntity, {
            uuid: versionUuid,
        });
        if (!version) return false;
        const current =
            currentUuid === null
                ? null
                : await transaction.findOneBy(FileVersionEntity, {
                      uuid: currentUuid,
                  });

        if (
            version.state !== FileState.OK ||
            (current && current.versionNumber > version.versionNumber)
        ) {
            if (version.state !== FileState.UPLOADING) {
                await transaction.update(
                    FileVersionEntity,
                    { uuid: versionUuid, inactiveSince: IsNull() },
                    { inactiveSince: new Date() },
                );
            }
            return false;
        }

        if (current) {
            await transaction.update(
                FileVersionEntity,
                { uuid: current.uuid },
                { inactiveSince: new Date() },
            );
        }
        await transaction.update(
            FileVersionEntity,
            { uuid: versionUuid },
            { inactiveSince: null },
        );
        await setCurrent(transaction, version.fileUuid, versionUuid);
        return true;
    });

/**
 * Gives up on a confirmed version that will not be read anymore. It is left
 * next to the current version until it expires.
 */
export const failVersion = (
    manager: EntityManager,
    version: Pick<FileVersionEntity, 'uuid' | 'fileUuid'>,
    reason: string,
): Promise<boolean> =>
    manager.transaction(async (transaction) => {
        const current = await lockFile(transaction, version.fileUuid);
        if (current === undefined || current === version.uuid) return false;
        const { affected } = await transaction.update(
            FileVersionEntity,
            {
                uuid: version.uuid,
                deletedAt: IsNull(),
                state: FileState.OK,
                // it was not the current version before
                inactiveSince: IsNull(),
            },
            {
                state: FileState.ERROR,
                stateComment: reason.slice(0, 1000),
                inactiveSince: new Date(),
            },
        );
        return affected === 1;
    });

/**
 * Starts restoring an older version: reserves a new version its content is
 * copied to. The retention of the older one starts over, so that it cannot
 * expire while it is copied.
 */
export const reserveRestore = (
    manager: EntityManager,
    { uuid, fileUuid }: FileVersionEntity,
    options: Pick<NewVersion, 'author' | 'uploadedByAction'>,
): Promise<FileVersionEntity> =>
    manager.transaction(async (transaction) => {
        const current = await requireLock(transaction, fileUuid);
        if (current === uuid) {
            throw new VersionConflictError('The version is already current');
        }
        const source = await transaction.findOneBy(FileVersionEntity, { uuid });
        if (source?.state !== FileState.OK) {
            throw new VersionConflictError('The version cannot be restored');
        }
        await transaction.update(
            FileVersionEntity,
            { uuid },
            { inactiveSince: new Date() },
        );
        return reserveVersion(transaction, fileUuid, {
            type: source.type,
            ...(source.origin ? { origin: source.origin } : {}),
            ...options,
        });
    });

/**
 * Finishes restoring a version once its content is copied: takes over what was
 * read from it and makes the copy the current version.
 *
 * @returns false if the restore was canceled or the file was deleted
 */
export const completeRestore = (
    manager: EntityManager,
    source: FileVersionEntity,
    restored: FileVersionEntity,
): Promise<boolean> =>
    manager.transaction(async (transaction) => {
        const confirmed = await confirmVersion(transaction, restored, {
            size: source.size,
            ...(source.hash ? { hash: source.hash } : {}),
        });
        if (!confirmed) return false;

        const topics = await transaction.findBy(TopicEntity, {
            fileVersionUuid: source.uuid,
        });
        await transaction.update(
            FileVersionEntity,
            { uuid: restored.uuid },
            {
                date: source.date,
                recordingStartDate: source.recordingStartDate ?? null,
                recordingEndDate: source.recordingEndDate ?? null,
                recordingDurationSeconds:
                    source.recordingDurationSeconds ?? null,
                recordingTimesCheckedAt: source.recordingTimesCheckedAt ?? null,
                topicStatsVersion: source.topicStatsVersion,
                attachmentIndexVersion: source.attachmentIndexVersion,
                attachmentIndexFailures: source.attachmentIndexFailures,
                unindexedAttachmentCount:
                    source.unindexedAttachmentCount ?? null,
            },
        );
        await transaction.save(
            TopicEntity,
            topics.map((topic) => copyTopic(transaction, topic, restored.uuid)),
        );
        await copyAttachmentIndex(transaction, source.uuid, restored.uuid);
        return settleVersion(transaction, restored.uuid);
    });

/**
 * Deletes a version that is neither current nor kept forever. Its object stays
 * for {@link DELETED_OBJECT_GRACE_DAYS}.
 */
export const deleteVersion = (
    manager: EntityManager,
    version: FileVersionEntity,
): Promise<void> =>
    manager.transaction(async (transaction) => {
        const current = await requireLock(transaction, version.fileUuid);
        if (current === version.uuid) {
            throw new VersionConflictError(
                'The current version cannot be deleted',
            );
        }
        const { affected } = await transaction.update(
            FileVersionEntity,
            {
                uuid: version.uuid,
                deletedAt: IsNull(),
                keepForever: false,
            },
            {
                deletedAt: new Date(),
                purgeAfter: daysFromNow(DELETED_OBJECT_GRACE_DAYS),
            },
        );
        if (affected !== 1) {
            throw new VersionConflictError(
                'A version that is kept forever cannot be deleted',
            );
        }
    });

/**
 * Keeps a version forever, or stops doing so. The retention then starts over,
 * nothing is deleted the night after.
 */
export const setKeepForever = (
    manager: EntityManager,
    { uuid, fileUuid }: FileVersionEntity,
    keepForever: boolean,
): Promise<void> =>
    manager.transaction(async (transaction) => {
        await requireLock(transaction, fileUuid);
        // under the lock: it may have become inactive just now
        const version = await transaction.findOneBy(FileVersionEntity, {
            uuid,
        });
        if (!version) throw new VersionConflictError('The version was deleted');
        const { affected } = await transaction.update(
            FileVersionEntity,
            { uuid: version.uuid, deletedAt: IsNull() },
            {
                keepForever,
                ...(version.inactiveSince ? { inactiveSince: new Date() } : {}),
            },
        );
        if (affected !== 1) {
            throw new VersionConflictError('The version was deleted');
        }
    });

/** Marks the objects of deleted files for removal, with the usual grace. */
export const schedulePurgeOfFiles = async (
    manager: EntityManager,
    fileUuids: string[],
): Promise<void> => {
    await manager.update(
        FileVersionEntity,
        { fileUuid: In(fileUuids), purgeAfter: IsNull() },
        { purgeAfter: daysFromNow(DELETED_OBJECT_GRACE_DAYS) },
    );
};

/**
 * Deletes versions whose retention is over. Their objects may be removed right
 * away: the retention was the grace period.
 *
 * @returns the deleted versions
 */
export const expireVersions = async (
    manager: EntityManager,
    now = new Date(),
): Promise<{ uuid: string; fileUuid: string; versionNumber: number }[]> => {
    const candidates = await manager
        .createQueryBuilder(FileVersionEntity, 'version')
        .innerJoin('version.file', 'file')
        .where('version.keepForever = false')
        .andWhere('version.inactiveSince < :cutoff', {
            cutoff: new Date(now.getTime() - VERSION_RETENTION_DAYS * DAY_MS),
        })
        .andWhere('file.activeVersionUuid <> version.uuid')
        .getMany();

    const expired: FileVersionEntity[] = [];
    for (const version of candidates) {
        const deleted = await manager.transaction(async (transaction) => {
            const current = await lockFile(transaction, version.fileUuid);
            if (current === undefined || current === version.uuid) return false;
            // only if nothing changed since the candidates were selected
            const { affected } = await transaction.update(
                FileVersionEntity,
                {
                    uuid: version.uuid,
                    deletedAt: IsNull(),
                    keepForever: false,
                    inactiveSince: version.inactiveSince ?? IsNull(),
                },
                { deletedAt: now, purgeAfter: now },
            );
            return affected === 1;
        });
        if (deleted) expired.push(version);
    }
    return expired;
};

/**
 * Removes the objects that are due, one version at a time.
 *
 * An object is only removed if nothing can refer to it anymore: the version or
 * its file is deleted, it is not the current version of a file, and no pending
 * copy needs its data.
 */
export const purgeObjects = async (
    manager: EntityManager,
    removeObject: (name: string) => Promise<void>,
    onError: (versionUuid: string, error: unknown) => void,
    now = new Date(),
): Promise<number> => {
    const due = await manager
        .createQueryBuilder(FileVersionEntity, 'version')
        .withDeleted()
        .where('version.purgeAfter <= :now', { now })
        .andWhere('version.purgedAt IS NULL')
        .getMany();

    let purged = 0;
    for (const { uuid, fileUuid } of due) {
        try {
            await manager.transaction(async (transaction) => {
                const current = await lockFile(transaction, fileUuid);
                const fileDeleted = current === undefined;
                // deletedAt is not part of what TypeORM selects by default
                const removable = await transaction
                    .createQueryBuilder(FileVersionEntity, 'version')
                    .withDeleted()
                    .where('version.uuid = :uuid', { uuid })
                    .andWhere('version.purgedAt IS NULL')
                    .andWhere('version.purgeAfter <= :now', { now })
                    .andWhere(
                        fileDeleted ? 'TRUE' : 'version.deletedAt IS NOT NULL',
                    )
                    // the state as well: a column that was not cleared must not
                    // keep an object forever
                    .andWhere(
                        `NOT EXISTS (
                            SELECT 1 FROM "file_version_entity" copy
                            JOIN "file_entity" file ON file."uuid" = copy."fileUuid"
                            WHERE copy."copySourceVersionUuid" = version."uuid"
                              AND copy."state" = 'UPLOADING'
                              AND copy."deletedAt" IS NULL
                              AND file."deletedAt" IS NULL)`,
                    )
                    .getExists();
                if (!removable || (!fileDeleted && current === uuid)) return;

                await removeObject(uuid);
                await transaction.query(
                    `UPDATE "file_version_entity"
                     SET "purgedAt" = $2, "deletedAt" = COALESCE("deletedAt", $2)
                     WHERE "uuid" = $1`,
                    [uuid, now],
                );
                purged++;
            });
        } catch (error: unknown) {
            onError(uuid, error);
        }
    }
    return purged;
};
