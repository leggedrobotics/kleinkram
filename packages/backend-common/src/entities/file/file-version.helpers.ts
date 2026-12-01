import { FileState } from '@kleinkram/shared';
import { DeepPartial, EntityManager } from 'typeorm';
import { FileVersionEntity } from './file-version.entity';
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

    await manager.transaction(async (transaction) => {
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
 * Persists the version-owned fields of `file` - state, size, hash, recording
 * window and so on - without writing the file row itself.
 *
 * Ingestion jobs hold on to a `FileEntity` for as long as it takes to read the
 * object out of storage. Saving that entity writes back every column it was
 * loaded with, `activeVersionUuid` included, which would silently undo a
 * version uploaded while the job was running. Writing only the version the job
 * actually worked on keeps the two independent.
 */
export const saveActiveVersion = async (
    manager: EntityManager,
    file: FileEntity,
): Promise<void> => {
    const version = file.activeVersion;
    if (!version) {
        throw new Error(
            `File ${file.uuid} has no active version to save the result to`,
        );
    }

    await manager.save(FileVersionEntity, version);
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
 * with {@link saveActiveVersion}; saving the file would activate the version.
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

/**
 * Makes a version the active one, unless a newer version already is.
 * `updatedAt` of the file is bumped: its content changed.
 */
export const activateVersion = async (
    manager: EntityManager,
    version: FileVersionEntity,
): Promise<void> => {
    await manager
        .createQueryBuilder()
        .update(FileEntity)
        .set({ activeVersionUuid: version.uuid })
        .where('uuid = :fileUuid', { fileUuid: version.fileUuid })
        .andWhere(
            `NOT EXISTS (
                SELECT 1 FROM file_version_entity active
                WHERE active.uuid = "activeVersionUuid"
                  AND active."deletedAt" IS NULL
                  AND active."versionNumber" > :versionNumber
            )`,
            { versionNumber: version.versionNumber },
        )
        .execute();
};

/**
 * Whether a version is a replacement whose upload has not finished: the file
 * still resolves to an older version, so dropping this one loses nothing.
 */
export const isPendingReplacement = (version: FileVersionEntity): boolean =>
    version.versionNumber > 1 &&
    [FileState.UPLOADING, FileState.CANCELED].includes(version.state);
