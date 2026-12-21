import { TriggerEvent } from '@kleinkram/shared';
import { UnrecoverableError } from 'bullmq';
import type {
    ActionJobs,
    FileCopyJobs,
    FileJobs,
    FileRepairJobs,
    JobName,
    TriggerJobs,
    TypedJob,
} from './contracts';
import {
    ActionJob,
    FileCopyJobName,
    FileJob,
    FileRepairJob,
    TriggerJob,
} from './contracts';

/** Whether a field of a payload has the value its job expects. */
type FieldCheck = (value: unknown) => boolean;

/** A check for every field of a payload, optional fields included. */
type PayloadChecks<Payload> = {
    readonly [Field in keyof Payload]-?: FieldCheck;
};

/** The payload checks of every job name of a queue. */
export type JobPayloadChecks<Jobs> = {
    readonly [Name in JobName<Jobs>]: PayloadChecks<Jobs[Name]>;
};

const isString: FieldCheck = (value) => typeof value === 'string';

const optional =
    (check: FieldCheck): FieldCheck =>
    (value) =>
        value === undefined || check(value);

const oneOf =
    (values: readonly unknown[]): FieldCheck =>
    (value) =>
        values.includes(value);

const fileUuidOnly = { fileUuid: isString };

export const FILE_JOB_PAYLOADS: JobPayloadChecks<FileJobs> = {
    [FileJob.PROCESS_DRIVE_FILE]: { queueUuid: isString },
    [FileJob.PROCESS_S3_FILE]: { queueUuid: isString, md5: optional(isString) },
    [FileJob.EXTRACT_HASH]: fileUuidOnly,
    [FileJob.RECORDING_TIMES_BACKFILL]: fileUuidOnly,
    [FileJob.TOPIC_STATS_BACKFILL]: fileUuidOnly,
    [FileJob.ATTACHMENT_INDEX_BACKFILL]: fileUuidOnly,
};

export const FILE_COPY_JOB_PAYLOADS: JobPayloadChecks<FileCopyJobs> = {
    [FileCopyJobName.COPY]: {
        copyUuid: isString,
        sourceUuid: isString,
        sourceVersionUuid: isString,
        sourceMissionUuid: optional(isString),
        actorUuid: isString,
    },
};

export const FILE_REPAIR_JOB_PAYLOADS: JobPayloadChecks<FileRepairJobs> = {
    [FileRepairJob.EXTRACT_TOPICS]: { fileUuid: isString, filename: isString },
};

export const TRIGGER_JOB_PAYLOADS: JobPayloadChecks<TriggerJobs> = {
    [TriggerJob.FILE_EVENT]: {
        fileUuid: isString,
        event: oneOf(Object.values(TriggerEvent)),
    },
    [TriggerJob.ACTION_COMPLETED]: { actionUuid: isString },
    [TriggerJob.CRON_CHECK]: { timestamp: isString },
};

export const ACTION_JOB_PAYLOADS: JobPayloadChecks<ActionJobs> = {
    [ActionJob.RUN]: { uuid: isString },
};

/**
 * The fields of `payload` that do not pass their check. Fields without a
 * check are allowed, so a replica that adds an optional field does not break
 * the workers of the version before it.
 */
export const invalidPayloadFields = (
    checks: Readonly<Record<string, FieldCheck>>,
    payload: unknown,
): string[] => {
    if (typeof payload !== 'object' || payload === null) {
        return Object.keys(checks);
    }
    const fields = payload as Record<string, unknown>;
    return Object.entries(checks)
        .filter(([field, check]) => !check(fields[field]))
        .map(([field]) => field);
};

/**
 * Fails a job whose payload does not have the shape its name declares, such
 * as one added by a replica of another version during a rolling deploy. The
 * job is not retried, since every attempt would find the same payload. A job
 * name without checks is left to the worker's `switch`.
 */
export const assertJobPayload = <Jobs>(
    job: TypedJob<Jobs>,
    checks: JobPayloadChecks<Jobs>,
): void => {
    const name: string = job.name;
    if (!Object.hasOwn(checks, name)) return;
    const payloadChecks = (
        checks as Readonly<Record<string, Readonly<Record<string, FieldCheck>>>>
    )[name];
    const invalid = invalidPayloadFields(payloadChecks, job.data);
    if (invalid.length === 0) return;
    throw new UnrecoverableError(
        `Job ${name} (${job.id ?? 'no id'}) on queue ${job.queueName} has an invalid payload: ${invalid.join(', ')} missing or of the wrong type`,
    );
};
