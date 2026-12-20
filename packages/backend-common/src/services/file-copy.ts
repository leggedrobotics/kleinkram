import type { JobsOptions } from 'bullmq';
import { fileCopyJobId } from '../queues/job-ids';

export { fileCopyJobId, fileCopyTriggerJobId } from '../queues/job-ids';

/** Copies a single queue consumer makes at the same time. */
export const FILE_COPY_CONCURRENCY = 4;

/**
 * How often a copy may be picked up again after its queue consumer died.
 * Every deployment kills the running copies, so this is above BullMQ's default
 * of 1.
 */
export const FILE_COPY_MAX_STALLED_COUNT = 5;

export interface FileCopyJob {
    /** The new file, created as `UPLOADING` before the job is queued. */
    copyUuid: string;
    sourceUuid: string;
    /** The version of the source to copy: the name of its stored object. */
    sourceVersionUuid: string;
    /** The mission the source was in when the copy was accepted. */
    sourceMissionUuid?: string;
    /** The user who asked for the copy. */
    actorUuid: string;
}

export const fileCopyJobOptions = (copyUuid: string): JobsOptions => ({
    jobId: fileCopyJobId(copyUuid),
    attempts: 3,
    backoff: { type: 'exponential', delay: 10_000 },
    removeOnComplete: true,
    // Kept to look into; the lost copies check removes a failed job before it
    // queues the copy again.
    removeOnFail: 1000,
});
