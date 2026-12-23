import type { JobsOptions, KeepJobs } from 'bullmq';
import type { QueueName } from './contracts';
import {
    actionCompletedJobId,
    cronCheckJobId,
    fileCopyTriggerJobId,
    fileUploadTriggerJobId,
} from './job-ids';

const DAY_S = 24 * 60 * 60;

/**
 * Finished jobs are kept to look into for a while. A count on a job trims the
 * completed or failed set of its whole queue, not just the jobs of its name.
 */
const KEEP_COMPLETED: KeepJobs = { age: DAY_S, count: 1000 };
const KEEP_FAILED: KeepJobs = { age: 7 * DAY_S, count: 1000 };

export type JobRetention = Pick<
    JobsOptions,
    'removeOnComplete' | 'removeOnFail'
>;

/** Retention of the jobs of an action queue (`actions-<host>`). */
export const ACTION_JOB_RETENTION: JobRetention = {
    removeOnComplete: true,
    removeOnFail: KEEP_FAILED,
};

/**
 * Retention of the jobs of each queue, which {@link jobRetention} gives to
 * every job added through `enqueue`. Options of the job itself take
 * precedence. `maintenance` sets it in the templates of its job schedulers.
 */
const JOB_RETENTION = new Map<QueueName, JobRetention>([
    [
        'files',
        {
            removeOnComplete: KEEP_COMPLETED,
            // Without a count: `stopJob` fails an ingestion while its worker
            // still runs, and its job has to stay until the worker is done, so
            // that a confirm in between answers 409 instead of queueing a
            // second ingestion. A burst of other failures must not trim it.
            removeOnFail: { age: 7 * DAY_S },
        },
    ],
    // The lost copies check removes a failed job before it queues the copy
    // again.
    ['file-copies', { removeOnComplete: true, removeOnFail: KEEP_FAILED }],
    [
        'file-repair',
        { removeOnComplete: KEEP_COMPLETED, removeOnFail: KEEP_FAILED },
    ],
    [
        'triggers',
        { removeOnComplete: KEEP_COMPLETED, removeOnFail: KEEP_FAILED },
    ],
]);

export const jobRetention = (queueName: string | undefined): JobRetention => {
    if (queueName === undefined) return {};
    const retention = JOB_RETENTION.get(queueName as QueueName);
    if (retention) return retention;
    return queueName.startsWith('actions-') ? ACTION_JOB_RETENTION : {};
};

/**
 * Trigger jobs that must start their actions once, however often they are
 * added. Their deduplication key outlives the job, which retention may trim
 * by count; the job id stays for looking the job up.
 */
const onceFor = (id: string, ttlMs: number): JobsOptions => ({
    jobId: id,
    deduplication: { id, ttl: ttlMs },
});

/**
 * The upload trigger of a copy. A copy job that runs again after its worker
 * died adds it again; the key covers its retries and stalls.
 */
export const fileCopyTriggerJobOptions = (copyUuid: string): JobsOptions =>
    onceFor(fileCopyTriggerJobId(copyUuid), DAY_S * 1000);

/** The upload trigger of an upload; the key covers confirms sent again. */
export const fileUploadTriggerJobOptions = (uploadUuid: string): JobsOptions =>
    onceFor(fileUploadTriggerJobId(uploadUuid), DAY_S * 1000);

/** One check per minute; the key covers clocks of API replicas that differ. */
export const cronCheckJobOptions = (at: Date): JobsOptions =>
    onceFor(cronCheckJobId(at), 10 * 60 * 1000);

/** Each action starts its completion triggers once. */
export const actionCompletedJobOptions = (actionUuid: string): JobsOptions =>
    onceFor(actionCompletedJobId(actionUuid), DAY_S * 1000);
