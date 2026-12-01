import { FileEntity } from '@backend-common/entities/file/file.entity';
import { FileState } from '@kleinkram/shared';
import { JobOptions } from 'bull';
import { EntityManager, In } from 'typeorm';

/**
 * Queue of the jobs that copy the data of a file inside the storage.
 *
 * Its own queue: Bull adds up the concurrency of all named processors of a
 * queue, so copies on the `file-queue` would compete with the ingestion.
 */
export const FILE_COPY_QUEUE = 'file-copy';

/** Copies a single queue consumer makes at the same time. */
export const FILE_COPY_CONCURRENCY = 4;

/**
 * How often a copy may be picked up again after its queue consumer died.
 * Every deployment kills the running copies, so this is above Bull's default
 * of 1.
 */
export const FILE_COPY_MAX_STALLED_COUNT = 5;

/**
 * States of a Bull job that will still run, or is running. A finished job
 * that was kept (see `removeOnFail` below) is not one of them, but still makes
 * Bull ignore a new job with the same id.
 */
export const PENDING_JOB_STATES: ReadonlySet<string> = new Set([
    'waiting',
    'active',
    'delayed',
    'paused',
]);

export interface FileCopyJob {
    /** The new file, created as `UPLOADING` before the job is queued. */
    copyUuid: string;
    sourceUuid: string;
    /** The mission the source was in when the copy was accepted. */
    sourceMissionUuid?: string;
    /** The user who asked for the copy. */
    actorUuid: string;
}

/** One job per copy, so a copy is never queued twice. */
export const fileCopyJobId = (copyUuid: string): string =>
    `file-copy:${copyUuid}`;

export const fileCopyJobOptions = (copyUuid: string): JobOptions => ({
    jobId: fileCopyJobId(copyUuid),
    attempts: 3,
    backoff: { type: 'exponential', delay: 10_000 },
    removeOnComplete: true,
    // Not `true`: Bull would drop a job that stalled too often before its
    // `failed` event is handled, and the copy could not be marked as ERROR.
    removeOnFail: 1000,
});

/**
 * Job id of the upload trigger of a copy. The same id for every attempt, so
 * a copy whose worker died after it was finished still triggers only once.
 */
export const fileCopyTriggerJobId = (copyUuid: string): string =>
    `file-copy-trigger:${copyUuid}`;

/**
 * Locks the files in a fixed order, so that two transactions that lock some
 * of the same files cannot deadlock, and returns those that exist.
 *
 * Deleting a file locks it for writing and accepting a copy locks its source
 * for reading, so one of them waits for the other: the copy finds the source
 * deleted, or the deletion finds the pending copy. Read the pending copies in
 * a query after this one, only that sees what was committed while waiting.
 */
export const lockFiles = async (
    manager: EntityManager,
    fileUuids: string[],
    mode: 'pessimistic_read' | 'pessimistic_write',
): Promise<FileEntity[]> =>
    manager
        .createQueryBuilder(FileEntity, 'file')
        .select(['file.uuid', 'file.filename', 'file.state'])
        .where({ uuid: In(fileUuids) })
        .orderBy('file.uuid')
        .setLock(mode)
        .getMany();

/**
 * The copies that still need the data of these files. The state is part of
 * the condition, so a column that was not cleared (e.g. by an older queue
 * consumer) never blocks a source.
 */
export const pendingCopiesOf = async (
    manager: EntityManager,
    sourceUuids: string[],
): Promise<FileEntity[]> =>
    manager.find(FileEntity, {
        select: { uuid: true, copySourceUuid: true },
        where: {
            copySourceUuid: In(sourceUuids),
            state: FileState.UPLOADING,
        },
    });
