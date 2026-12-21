import { TriggerEvent } from '@kleinkram/shared';
import type { ConnectionOptions, Job, JobsOptions } from 'bullmq';
import { Queue } from 'bullmq';
import { redis } from '../consts';
import { ATTACHMENT_INDEX_BACKFILL_JOB } from '../services/attachment-index-backfill';
import type { FileCopyJob } from '../services/file-copy';
import { RECORDING_TIMES_BACKFILL_JOB } from '../services/recording-times-backfill';
import { TOPIC_STATS_BACKFILL_JOB } from '../services/topic-stats-backfill';
import { jobRetention } from './job-options';

/** Prefix of the Redis keys of every queue. */
export const QUEUE_PREFIX = 'bullmq';

/** Redis pub/sub channel on which the API asks queue consumers to cancel an action. */
export const ACTION_CANCELLATION_CHANNEL = 'action-cancellation';

/** Connection and key prefix shared by every queue and worker. */
export const queueConnection: {
    connection: ConnectionOptions;
    prefix: string;
} = { connection: redis, prefix: QUEUE_PREFIX };

export const QueueName = {
    /** Ingestion of uploads and Google Drive imports, hash and backfills. */
    FILES: 'files',
    /** Copies of file data inside the storage (`POST /files/copy`). */
    FILE_COPIES: 'file-copies',
    /** Repairs the API asks for, such as extracting the topics again. */
    FILE_REPAIR: 'file-repair',
    /** File events, completed actions and time schedules that start actions. */
    TRIGGERS: 'triggers',
    /** Recurring jobs of the queue consumer, run by one replica each time. */
    MAINTENANCE: 'maintenance',
} as const;

export type QueueName = (typeof QueueName)[keyof typeof QueueName];

/**
 * Every queue consumer has an action queue of its own, so the API can send an
 * action to the worker with the right hardware.
 */
export const actionQueueName = (workerIdentifier: string): string =>
    `actions-${workerIdentifier}`;

export const FileJob = {
    PROCESS_DRIVE_FILE: 'processDriveFile',
    PROCESS_S3_FILE: 'processS3File',
    EXTRACT_HASH: 'extractHashFromS3',
    RECORDING_TIMES_BACKFILL: RECORDING_TIMES_BACKFILL_JOB,
    TOPIC_STATS_BACKFILL: TOPIC_STATS_BACKFILL_JOB,
    ATTACHMENT_INDEX_BACKFILL: ATTACHMENT_INDEX_BACKFILL_JOB,
} as const;

export interface FileJobs {
    [FileJob.PROCESS_DRIVE_FILE]: { queueUuid: string };
    /** `md5` is the hash the client reported; the worker reads the stored hash. */
    [FileJob.PROCESS_S3_FILE]: { queueUuid: string; md5?: string };
    [FileJob.EXTRACT_HASH]: { fileUuid: string };
    [FileJob.RECORDING_TIMES_BACKFILL]: { fileUuid: string };
    [FileJob.TOPIC_STATS_BACKFILL]: { fileUuid: string };
    [FileJob.ATTACHMENT_INDEX_BACKFILL]: { fileUuid: string };
}

export const FileCopyJobName = { COPY: 'copy' } as const;

export interface FileCopyJobs {
    [FileCopyJobName.COPY]: FileCopyJob;
}

export const FileRepairJob = {
    EXTRACT_TOPICS: 'extract-topics-repair',
} as const;

export interface FileRepairJobs {
    [FileRepairJob.EXTRACT_TOPICS]: { fileUuid: string; filename: string };
}

export const TriggerJob = {
    FILE_EVENT: 'fileEvent',
    ACTION_COMPLETED: 'actionCompleted',
    CRON_CHECK: 'cronCheck',
} as const;

export interface TriggerJobs {
    [TriggerJob.FILE_EVENT]: { fileUuid: string; event: TriggerEvent };
    [TriggerJob.ACTION_COMPLETED]: { actionUuid: string };
    /** `timestamp` is the minute the check is for, as an ISO string. */
    [TriggerJob.CRON_CHECK]: { timestamp: string };
}

export const ActionJob = { RUN: 'action' } as const;

export interface ActionJobs {
    /** `uuid` is the action, and also the id of its job. */
    [ActionJob.RUN]: { uuid: string };
}

export const ScheduledJob = {
    EXPIRE_GROUP_MEMBERSHIPS: 'expire-group-memberships',
    RECORDING_TIMES_BACKFILL: 'recording-times-backfill',
    TOPIC_STATS_BACKFILL: 'topic-stats-backfill',
    ATTACHMENT_INDEX_BACKFILL: 'attachment-index-backfill',
    REQUEUE_LOST_COPIES: 'requeue-lost-copies',
    CLEANUP_FAILED_UPLOADS: 'cleanup-failed-uploads',
    RECONCILE_STORAGE: 'reconcile-storage',
    FIX_FILE_HASHES: 'fix-file-hashes',
    APPLY_RETENTION: 'apply-retention',
} as const;

export type ScheduledJobName = (typeof ScheduledJob)[keyof typeof ScheduledJob];

/** The scheduler fires them, they carry no data. */
export type ScheduledJobs = Record<ScheduledJobName, Record<string, never>>;

/** Job names of a queue, from its map of job name to payload. */
export type JobName<Jobs> = Extract<keyof Jobs, string>;

/** A queue that takes jobs only through {@link enqueue}. */
export type TypedQueue<Jobs> = Omit<
    Queue<Jobs[JobName<Jobs>], unknown, JobName<Jobs>>,
    'add' | 'addBulk'
>;

/**
 * A job of the queue, narrowed to its payload by a check of `job.name`.
 */
export type TypedJob<Jobs, Name extends JobName<Jobs> = JobName<Jobs>> = {
    [N in Name]: Job<Jobs[N], unknown, N>;
}[Name];

/** What {@link enqueue} needs of a queue, without BullMQ's inferred types. */
interface JobAdder {
    name: string;
    add: (name: string, data: unknown, options?: JobsOptions) => Promise<Job>;
}

/**
 * The error for a job name its worker has no case for. Taking `never` makes
 * the compiler check that a `switch` on `job.name` covers every name.
 */
export const unknownJob = (job: never): Error =>
    new Error(`Unknown job name ${(job as { name: string }).name}`);

/**
 * Adds a job whose payload is checked against its name, with the retention of
 * its queue unless `options` sets its own.
 */
export const enqueue = <Jobs, Name extends JobName<Jobs>>(
    queue: TypedQueue<Jobs>,
    name: Name,
    data: Jobs[Name],
    options?: JobsOptions,
): Promise<Job<Jobs[Name], unknown, Name>> =>
    (queue as unknown as JobAdder).add(name, data, {
        ...jobRetention((queue as Partial<JobAdder>).name),
        ...options,
    }) as Promise<Job<Jobs[Name], unknown, Name>>;

/**
 * A queue to add jobs to, outside of a Nest module that registers it. The
 * caller closes it.
 */
export const createQueue = <Jobs>(name: string): TypedQueue<Jobs> =>
    new Queue(name, queueConnection);

/**
 * States of a job that will still run, or is running. A finished job that was
 * kept is not one of them, but its id stays taken: a new job with that id is
 * not added.
 */
export const PENDING_JOB_STATES: ReadonlySet<string> = new Set([
    'waiting',
    'active',
    'delayed',
    'prioritized',
    'waiting-children',
]);
