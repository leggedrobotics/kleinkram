import { FileVersionEntity } from '@kleinkram/backend-common/entities/file/file-version.entity';
import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import { PENDING_JOB_STATES } from '@kleinkram/backend-common/queues/contracts';
import { FileState } from '@kleinkram/shared';
import { IsNull, LessThanOrEqual, Repository } from 'typeorm';

/** Uploads older than this are considered failed. */
const STALE_UPLOAD_MS = 12 * 60 * 60 * 1000;

interface CopyJob {
    getState: () => Promise<string>;
}

/**
 * Marks files that stayed `UPLOADING` for too long as `ERROR` and returns
 * them.
 *
 * Copies are `UPLOADING` too until their data is copied. They have a source
 * and are left to the sweep of lost copies. Only copies from before that
 * column existed are told apart by their job: a large batch can be queued for
 * longer than an upload may take.
 */
export const failStaleUploads = async (
    fileRepository: Repository<FileEntity>,
    getCopyJob: (fileUuid: string) => Promise<CopyJob | undefined>,
    log: { debug: (message: string) => void },
): Promise<FileEntity[]> => {
    const stale = await fileRepository.find({
        where: {
            activeVersion: {
                state: FileState.UPLOADING,
                copySourceVersionUuid: IsNull(),
                updatedAt: LessThanOrEqual(
                    new Date(Date.now() - STALE_UPLOAD_MS),
                ),
            },
        },
        relations: { mission: true },
    });

    const failed: FileEntity[] = [];
    for (const file of stale) {
        const job = await getCopyJob(file.uuid);
        if (job && PENDING_JOB_STATES.has(await job.getState())) {
            log.debug(`File ${file.uuid} is still being copied, skipping`);
            continue;
        }
        // conditional: the upload may be finished or deleted by now
        const update = await fileRepository.manager.update(
            FileVersionEntity,
            {
                uuid: file.storageUuid,
                state: FileState.UPLOADING,
                deletedAt: IsNull(),
            },
            {
                state: FileState.ERROR,
                stateComment:
                    'Upload timed out (remained in UPLOADING state for over 12 hours)',
            },
        );
        if (update.affected) failed.push(file);
    }
    return failed;
};
