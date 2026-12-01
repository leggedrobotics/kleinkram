import { KEEP_UPDATED_AT } from '@kleinkram/backend-common/entities/base-entity.entity';
import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import {
    FileCopyJob,
    fileCopyJobId,
    fileCopyJobOptions,
    PENDING_JOB_STATES,
} from '@kleinkram/backend-common/services/file-copy';
import { FileState } from '@kleinkram/shared';
import { Queue } from 'bull';
import { IsNull, LessThanOrEqual, Not, Repository } from 'typeorm';

/** The API queues the jobs after it committed the copies, leave it the time. */
const LOST_GRACE_PERIOD_MS = 10 * 60 * 1000;

/** A copy that is lost this often will most likely never be finished. */
export const MAX_COPY_REQUEUES = 3;

export interface LostCopiesResult {
    requeued: number;
    failed: number;
}

interface Log {
    error: (message: string) => void;
}

/**
 * Whether the copy has a job that will finish it. A job that was kept although
 * it ended is removed: it could not record its result, and Bull would ignore a
 * new job with its id. Removing fails for a job that is running after all.
 */
const hasPendingJob = async (
    queue: Queue<FileCopyJob>,
    copyUuid: string,
): Promise<boolean> => {
    const job = await queue.getJob(fileCopyJobId(copyUuid));
    if (!job) return false;
    if (PENDING_JOB_STATES.has(await job.getState())) return true;
    await job.remove();
    return false;
};

const requeue = async (
    fileRepository: Repository<FileEntity>,
    queue: Queue<FileCopyJob>,
    copy: FileEntity,
): Promise<keyof LostCopiesResult | undefined> => {
    if (!copy.copySourceUuid || !copy.creator) return undefined;
    if (await hasPendingJob(queue, copy.uuid)) return undefined;

    // conditional: the copy may be finished or deleted by now
    const stillPending = {
        uuid: copy.uuid,
        state: FileState.UPLOADING,
        copySourceUuid: copy.copySourceUuid,
        copyRequeues: copy.copyRequeues,
        deletedAt: IsNull(),
    };
    if (copy.copyRequeues >= MAX_COPY_REQUEUES) {
        const update = await fileRepository.update(stillPending, {
            state: FileState.ERROR,
            stateComment: `The copy was interrupted and queued again ${MAX_COPY_REQUEUES.toString()} times without success`,
            copySourceUuid: null,
        });
        return update.affected ? 'failed' : undefined;
    }

    // counted first, so that a copy whose job cannot be added is bounded too
    const update = await fileRepository.update(stillPending, {
        copyRequeues: copy.copyRequeues + 1,
        ...KEEP_UPDATED_AT,
    });
    if (!update.affected) return undefined;
    await queue.add(
        {
            copyUuid: copy.uuid,
            sourceUuid: copy.copySourceUuid,
            // The source may have been moved since the copy was accepted, so
            // its mission of that time (for the audit log) is not known.
            actorUuid: copy.creator.uuid,
        },
        fileCopyJobOptions(copy.uuid),
    );
    return 'requeued';
};

/**
 * Queues copies again whose job is gone: the API died before it queued it, or
 * Redis lost its data. The job id is made from the copy, so a copy never has
 * two jobs.
 */
export const requeueLostCopies = async (
    fileRepository: Repository<FileEntity>,
    queue: Queue<FileCopyJob>,
    log: Log,
): Promise<LostCopiesResult> => {
    const result: LostCopiesResult = { requeued: 0, failed: 0 };
    const copies = await fileRepository.find({
        select: {
            uuid: true,
            copySourceUuid: true,
            copyRequeues: true,
            creator: { uuid: true },
        },
        where: {
            state: FileState.UPLOADING,
            copySourceUuid: Not(IsNull()),
            createdAt: LessThanOrEqual(
                new Date(Date.now() - LOST_GRACE_PERIOD_MS),
            ),
        },
        relations: { creator: true },
        order: { createdAt: 'ASC' },
    });
    for (const copy of copies) {
        try {
            const outcome = await requeue(fileRepository, queue, copy);
            if (outcome) result[outcome] += 1;
        } catch (error: unknown) {
            log.error(
                `Checking the copy ${copy.uuid} failed: ${String(error)}`,
            );
        }
    }
    return result;
};
