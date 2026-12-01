import { EntityManager } from 'typeorm';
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

/** The latest attempt to upload a file. */
export const findNewestUpload = (
    manager: EntityManager,
    fileUuid: string,
): Promise<UploadEntity | null> =>
    manager.findOne(UploadEntity, {
        where: { file: { uuid: fileUuid } },
        order: { createdAt: 'DESC' },
    });
