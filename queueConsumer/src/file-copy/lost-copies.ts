import { KEEP_UPDATED_AT } from '@kleinkram/backend-common/entities/base-entity.entity';
import { FileVersionEntity } from '@kleinkram/backend-common/entities/file/file-version.entity';
import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import {
    enqueue,
    FileCopyJobName,
    FileCopyJobs,
    PENDING_JOB_STATES,
    TypedQueue,
} from '@kleinkram/backend-common/queues/contracts';
import { fileCopyJobId } from '@kleinkram/backend-common/queues/job-ids';
import { fileCopyJobOptions } from '@kleinkram/backend-common/services/file-copy';
import { FileState } from '@kleinkram/shared';
import { EntityManager, IsNull, LessThanOrEqual, Not } from 'typeorm';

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
 * it ended is removed: it could not record its result, and a new job with its id
 * would not be added. Removing fails for a job that is running after all.
 */
const hasPendingJob = async (
    queue: TypedQueue<FileCopyJobs>,
    copyUuid: string,
): Promise<boolean> => {
    const job = await queue.getJob(fileCopyJobId(copyUuid));
    if (!job) return false;
    if (PENDING_JOB_STATES.has(await job.getState())) return true;
    await job.remove();
    return false;
};

const requeue = async (
    manager: EntityManager,
    queue: TypedQueue<FileCopyJobs>,
    copy: FileVersionEntity,
): Promise<keyof LostCopiesResult | undefined> => {
    // a copy has a single version, with the uuid of the file
    const { uuid, copySourceVersionUuid, copyRequeues } = copy;
    // the join leaves out files that are deleted
    const creator = (copy.file as FileEntity | null)?.creator;
    if (!copySourceVersionUuid || !creator) return undefined;
    if (await hasPendingJob(queue, uuid)) return undefined;

    // conditional: the copy may be finished by now
    const stillPending = {
        uuid,
        state: FileState.UPLOADING,
        copySourceVersionUuid,
        copyRequeues,
        deletedAt: IsNull(),
    };
    if (copyRequeues >= MAX_COPY_REQUEUES) {
        const update = await manager.update(FileVersionEntity, stillPending, {
            state: FileState.ERROR,
            stateComment: `The copy was interrupted and queued again ${MAX_COPY_REQUEUES.toString()} times without success`,
            copySourceVersionUuid: null,
        });
        return update.affected ? 'failed' : undefined;
    }

    // counted first, so that a copy whose job cannot be added is bounded too
    const update = await manager.update(FileVersionEntity, stillPending, {
        copyRequeues: copyRequeues + 1,
        ...KEEP_UPDATED_AT,
    });
    if (!update.affected) return undefined;
    const source = await manager.findOne(FileVersionEntity, {
        where: { uuid: copySourceVersionUuid },
        select: { uuid: true, fileUuid: true },
        withDeleted: true,
    });
    await enqueue(
        queue,
        FileCopyJobName.COPY,
        {
            copyUuid: uuid,
            sourceUuid: source?.fileUuid ?? copySourceVersionUuid,
            sourceVersionUuid: copySourceVersionUuid,
            // The source may have been moved since the copy was accepted, so
            // its mission of that time (for the audit log) is not known.
            actorUuid: creator.uuid,
        },
        fileCopyJobOptions(uuid),
    );
    return 'requeued';
};

/**
 * Queues copies again whose job is gone: the API died before it queued it, or
 * Redis lost its data. The job id is made from the copy, so a copy never has
 * two jobs.
 */
export const requeueLostCopies = async (
    manager: EntityManager,
    queue: TypedQueue<FileCopyJobs>,
    log: Log,
): Promise<LostCopiesResult> => {
    const result: LostCopiesResult = { requeued: 0, failed: 0 };
    const copies = await manager.find(FileVersionEntity, {
        where: {
            state: FileState.UPLOADING,
            copySourceVersionUuid: Not(IsNull()),
            createdAt: LessThanOrEqual(
                new Date(Date.now() - LOST_GRACE_PERIOD_MS),
            ),
        },
        relations: { file: { creator: true } },
        order: { createdAt: 'ASC' },
    });
    for (const copy of copies) {
        try {
            const outcome = await requeue(manager, queue, copy);
            if (outcome) result[outcome] += 1;
        } catch (error: unknown) {
            log.error(
                `Checking the copy ${copy.uuid} failed: ${String(error)}`,
            );
        }
    }
    return result;
};
