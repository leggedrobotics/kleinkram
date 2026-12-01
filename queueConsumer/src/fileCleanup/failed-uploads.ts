import { FileVersionEntity } from '@kleinkram/backend-common/entities/file/file-version.entity';
import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import { FileState } from '@kleinkram/shared';
import { IsNull, LessThanOrEqual, Repository } from 'typeorm';

/** Uploads older than this are considered failed. */
const STALE_UPLOAD_MS = 12 * 60 * 60 * 1000;

/** States of a Bull job that will still run, or is running. */
const PENDING_JOB_STATES = new Set(['waiting', 'active', 'delayed', 'paused']);

interface CopyJob {
    getState: () => Promise<string>;
}

/**
 * Marks files that stayed `UPLOADING` for too long as `ERROR` and returns
 * them.
 *
 * Copies are `UPLOADING` too until their data is copied. A large batch of
 * copies can be queued for longer than an upload may take, so a copy whose
 * job still exists is left alone.
 */
export const failStaleUploads = async (
    fileRepository: Repository<FileEntity>,
    getCopyJob: (fileUuid: string) => Promise<CopyJob | null>,
    log: { debug: (message: string) => void },
): Promise<FileEntity[]> => {
    const stale = await fileRepository.find({
        where: {
            activeVersion: {
                state: FileState.UPLOADING,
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
