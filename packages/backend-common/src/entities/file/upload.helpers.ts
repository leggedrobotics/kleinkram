import { EntityManager } from 'typeorm';
import { FileEntity } from './file.entity';
import { UploadEntity } from './upload.entity';

/**
 * The uuid of the file an id from an upload belongs to: clients name an
 * upload by the uuid of the attempt, which is also its storage key. Any other
 * uuid is returned as is.
 */
export const resolveUploadedFileUuid = async (
    manager: EntityManager,
    uuid: string,
): Promise<string> => {
    const upload = await manager.findOne(UploadEntity, {
        where: { uuid },
        relations: { file: true },
        select: { uuid: true, file: { uuid: true } },
    });
    return upload?.file?.uuid ?? uuid;
};

/**
 * Locks a file until the transaction ends. Reserving, confirming and canceling
 * an upload all change the same file, so each of them takes this lock before
 * it looks at anything.
 */
export const lockFile = async (
    manager: EntityManager,
    fileUuid: string,
): Promise<FileEntity | null> =>
    manager.findOne(FileEntity, {
        where: { uuid: fileUuid },
        loadEagerRelations: false,
        // blocks other changes of the row, but not inserts that refer to it
        // (audit events are written on a connection of their own)
        lock: { mode: 'for_no_key_update' },
    });

/** The latest attempt to upload a file. */
export const findNewestUpload = (
    manager: EntityManager,
    fileUuid: string,
): Promise<UploadEntity | null> =>
    manager.findOne(UploadEntity, {
        where: { file: { uuid: fileUuid } },
        order: { createdAt: 'DESC' },
    });
