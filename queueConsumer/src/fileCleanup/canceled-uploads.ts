import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import { IStorageBucket } from '@kleinkram/backend-common/modules/storage/types';
import {
    lockFiles,
    pendingCopiesOf,
} from '@kleinkram/backend-common/services/file-copy';
import { FileState } from '@kleinkram/shared';
import { Repository } from 'typeorm';

/**
 * Deletes a canceled upload and its data, unless it was uploaded again
 * meanwhile or a copy still needs its data.
 *
 * @returns whether the file was deleted.
 */
export const deleteCanceledUpload = async (
    fileRepository: Repository<FileEntity>,
    dataStorage: Pick<IStorageBucket, 'deleteFile'>,
    uuid: string,
    log: { error: (message: string) => void },
): Promise<boolean> =>
    fileRepository.manager.transaction(async (manager) => {
        const files = await lockFiles(manager, [uuid], 'pessimistic_write');
        if (files.at(0)?.state !== FileState.CANCELED) return false;
        const copies = await pendingCopiesOf(manager, [uuid]);
        if (copies.length > 0) return false;

        await manager.softDelete(FileEntity, { uuid });
        await dataStorage.deleteFile(uuid).catch((error: unknown) => {
            log.error(
                `Failed to delete S3 object for ${uuid}: ${String(error)}`,
            );
        });
        return true;
    });
