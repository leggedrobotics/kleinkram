import type { StoragePort } from '@backend-common/modules/storage/types';
import { EntityManager } from 'typeorm';
import { resolveFileUuid } from './file-version.helpers';
import { UploadEntity } from './upload.entity';

/**
 * Whether uploads write the key of their version directly. Where the storage
 * renames without copying, an upload writes a key of its own and the confirm
 * renames it; elsewhere a rename would copy the whole file, so the upload
 * writes the version's key with credentials that can only create it.
 */
export const uploadsToVersionKey = (storage: StoragePort): boolean =>
    !storage.canRenameWithoutCopy;

/** An upload, with the version it is for. */
export const findUpload = (
    manager: EntityManager,
    uuid: string,
): Promise<UploadEntity | null> =>
    manager.findOne(UploadEntity, {
        where: { uuid },
        relations: { file: true, version: true },
        loadEagerRelations: false,
    });

/**
 * The uuid of the version an id from an upload belongs to: clients name an
 * upload by the uuid of the attempt. Any other uuid is returned as is.
 */
export const resolveUploadedVersionUuid = async (
    manager: EntityManager,
    uuid: string,
): Promise<string> => {
    const upload = await findUpload(manager, uuid);
    return upload?.version?.uuid ?? uuid;
};

/** Same for the file the upload belongs to, also for the uuid of a version. */
export const resolveUploadedFileUuid = async (
    manager: EntityManager,
    uuid: string,
): Promise<string> => {
    const upload = await findUpload(manager, uuid);
    return upload?.file?.uuid ?? resolveFileUuid(manager, uuid);
};

/** The latest attempt to upload a version. */
export const findNewestUpload = (
    manager: EntityManager,
    versionUuid: string,
): Promise<UploadEntity | null> =>
    manager.findOne(UploadEntity, {
        where: { version: { uuid: versionUuid } },
        order: { createdAt: 'DESC' },
        loadEagerRelations: false,
    });
