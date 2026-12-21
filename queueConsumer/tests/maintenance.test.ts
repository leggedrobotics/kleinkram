import type {
    ScheduledJobs,
    TypedJob,
    TypedQueue,
} from '@kleinkram/backend-common/queues/contracts';
import { ScheduledJob } from '@kleinkram/backend-common/queues/contracts';
import { once } from 'node:events';
import type { AccessGroupExpiryProvider } from '../src/accessGroupExpiry/access-group-expiry.provider';
import type { LostCopiesProvider } from '../src/file-copy/lost-copies.provider';
import type { AttachmentIndexBackfillProvider } from '../src/file-processor/attachment-index-backfill.provider';
import type { RecordingTimesBackfillProvider } from '../src/file-processor/recording-times-backfill.provider';
import type { TopicStatsBackfillProvider } from '../src/file-processor/topic-stats-backfill.provider';
import type { FileCleanupQueueProcessorProvider } from '../src/fileCleanup/file-cleanup-queue-processor.provider';
import { MaintenanceProcessor } from '../src/maintenance/maintenance.processor';
import {
    ACQUIRE_SCRIPT,
    RELEASE_SCRIPT,
    RENEW_SCRIPT,
} from '../src/maintenance/task-lock';

/** Lock holders by key, shared by every processor like one Redis. */
const locks = new Map<string, string>();

jest.mock('ioredis', () => ({
    Redis: class {
        eval(script: string, _keys: number, key: string, holder: string) {
            const current = locks.get(key);
            if (script === ACQUIRE_SCRIPT) {
                if (current !== undefined && current !== holder) {
                    return Promise.resolve(0);
                }
                locks.set(key, holder);
                return Promise.resolve(1);
            }
            if (script === RENEW_SCRIPT) {
                return Promise.resolve(current === holder ? 1 : 0);
            }
            if (script === RELEASE_SCRIPT && current === holder) {
                locks.delete(key);
                return Promise.resolve(1);
            }
            return Promise.resolve(0);
        }
        quit() {
            return Promise.resolve('OK');
        }
    },
}));
jest.mock('@kleinkram/backend-common/consts', () => ({ redis: {} }));

// The queue consumer logger ships to Loki, keep it out of unit tests.
jest.mock('../src/logger', () => ({
    /* eslint-disable-next-line @typescript-eslint/naming-convention */
    __esModule: true,
    default: { error: jest.fn(), warn: jest.fn(), debug: jest.fn() },
}));
// NestJS ships as ES modules, which this jest setup cannot load.
jest.mock('@nestjs/common', () => ({ Injectable: () => jest.fn() }));
jest.mock('@nestjs/schedule', () => ({
    CronExpression: {
        EVERY_4_HOURS: '0 0-23/4 * * *',
        EVERY_HOUR: '0 0-23/1 * * *',
        EVERY_10_MINUTES: '0 */10 * * * *',
        EVERY_DAY_AT_1AM: '0 01 * * *',
        EVERY_DAY_AT_2AM: '0 02 * * *',
        EVERY_DAY_AT_3AM: '0 03 * * *',
        EVERY_DAY_AT_5AM: '0 05 * * *',
    },
}));
jest.mock('@nestjs/bullmq', () => ({
    InjectQueue: () => jest.fn(),
    Processor: () => jest.fn(),
    OnWorkerEvent: () => jest.fn(),
    WorkerHost: Object,
}));
jest.mock('../src/tracing', () => ({ TraceJob: () => jest.fn() }));
// Only used as types and constructor arguments here.
jest.mock('../src/accessGroupExpiry/access-group-expiry.provider', () => ({}));
jest.mock('../src/file-copy/lost-copies.provider', () => ({}));
jest.mock(
    '../src/file-processor/attachment-index-backfill.provider',
    () => ({}),
);
jest.mock(
    '../src/file-processor/recording-times-backfill.provider',
    () => ({}),
);
jest.mock('../src/file-processor/topic-stats-backfill.provider', () => ({}));
jest.mock(
    '../src/fileCleanup/file-cleanup-queue-processor.provider',
    () => ({}),
);

type ScheduledJobOf = TypedJob<ScheduledJobs>;

const jobOf = (name: string, id: string): ScheduledJobOf =>
    ({ name, id, data: {} }) as unknown as ScheduledJobOf;

/** A task that runs until `finish` is called. */
const pendingTask = () => {
    const finished = new EventTarget();
    const run = jest.fn(async () => {
        await once(finished, 'finish');
    });
    return {
        run,
        finish: () => {
            finished.dispatchEvent(new Event('finish'));
        },
    };
};

const setup = (schedulers: { key: string; pattern?: string }[] = []) => {
    const queue = {
        toKey: (type: string) => `bullmq:maintenance:${type}`,
        upsertJobScheduler: jest.fn(() => Promise.resolve()),
        getJobSchedulers: jest.fn(() => Promise.resolve(schedulers)),
        removeJobScheduler: jest.fn(() => Promise.resolve(true)),
    };
    const lostCopies = { requeueLostCopies: jest.fn(() => Promise.resolve()) };
    const fileCleanup = {
        cleanupFailedUploads: jest.fn(() => Promise.resolve()),
        reconcileStorage: jest.fn(() => Promise.resolve()),
        fixFileHashes: jest.fn(() => Promise.resolve()),
        applyRetention: jest.fn(() => Promise.resolve()),
    };
    const processor = new MaintenanceProcessor(
        queue as unknown as TypedQueue<ScheduledJobs>,
        {
            removeExpiredAccessGroups: jest.fn(() => Promise.resolve()),
        } as unknown as AccessGroupExpiryProvider,
        fileCleanup as unknown as FileCleanupQueueProcessorProvider,
        {
            backfillRecordingTimes: jest.fn(() => Promise.resolve()),
        } as unknown as RecordingTimesBackfillProvider,
        {
            backfillTopicStats: jest.fn(() => Promise.resolve()),
        } as unknown as TopicStatsBackfillProvider,
        {
            backfillAttachmentIndex: jest.fn(() => Promise.resolve()),
        } as unknown as AttachmentIndexBackfillProvider,
        lostCopies as unknown as LostCopiesProvider,
    );
    return { processor, queue, lostCopies, fileCleanup };
};

describe('Maintenance Processor', () => {
    afterEach(() => {
        locks.clear();
    });

    test('should run the task named by the job', async () => {
        const { processor, lostCopies, fileCleanup } = setup();

        await processor.process(
            jobOf(ScheduledJob.REQUEUE_LOST_COPIES, 'repeat:a:1'),
        );

        expect(lostCopies.requeueLostCopies).toHaveBeenCalledTimes(1);
        expect(fileCleanup.reconcileStorage).not.toHaveBeenCalled();
    });

    test('if a run of a task is in progress on another replica, should skip this run', async () => {
        const first = setup();
        const second = setup();
        const task = pendingTask();
        first.fileCleanup.reconcileStorage = task.run;

        const running = first.processor.process(
            jobOf(ScheduledJob.RECONCILE_STORAGE, 'repeat:r:1'),
        );
        await second.processor.process(
            jobOf(ScheduledJob.RECONCILE_STORAGE, 'repeat:r:2'),
        );
        task.finish();
        await running;

        expect(task.run).toHaveBeenCalledTimes(1);
        expect(second.fileCleanup.reconcileStorage).not.toHaveBeenCalled();
    });

    test('if two jobs of a task start together, should run the task exactly once', async () => {
        const { processor, fileCleanup } = setup();
        const task = pendingTask();
        fileCleanup.applyRetention = task.run;

        const runs = Promise.all([
            processor.process(
                jobOf(ScheduledJob.APPLY_RETENTION, 'repeat:a:1'),
            ),
            processor.process(
                jobOf(ScheduledJob.APPLY_RETENTION, 'repeat:a:2'),
            ),
        ]);
        await new Promise(setImmediate);
        task.finish();
        await runs;

        expect(task.run).toHaveBeenCalledTimes(1);
    });

    test('if the previous run of a task has finished, should run it again', async () => {
        const { processor, fileCleanup } = setup();

        await processor.process(
            jobOf(ScheduledJob.FIX_FILE_HASHES, 'repeat:f:1'),
        );
        await processor.process(
            jobOf(ScheduledJob.FIX_FILE_HASHES, 'repeat:f:2'),
        );

        expect(fileCleanup.fixFileHashes).toHaveBeenCalledTimes(2);
    });

    test('if a task fails, should release its lock and fail the job', async () => {
        const { processor, fileCleanup } = setup();
        fileCleanup.fixFileHashes.mockRejectedValueOnce(
            new Error('storage down'),
        );

        await expect(
            processor.process(
                jobOf(ScheduledJob.FIX_FILE_HASHES, 'repeat:f:1'),
            ),
        ).rejects.toThrow('storage down');
        await processor.process(
            jobOf(ScheduledJob.FIX_FILE_HASHES, 'repeat:f:2'),
        );

        expect(fileCleanup.fixFileHashes).toHaveBeenCalledTimes(2);
    });

    test('if a stalled job is picked up again, should take over its own lock', async () => {
        const { processor, fileCleanup } = setup();
        locks.set('bullmq:maintenance:lock-apply-retention', 'repeat:a:1');

        await processor.process(
            jobOf(ScheduledJob.APPLY_RETENTION, 'repeat:a:1'),
        );

        expect(fileCleanup.applyRetention).toHaveBeenCalledTimes(1);
    });

    test('should run a task while another task is in progress', async () => {
        const { processor, fileCleanup } = setup();
        const task = pendingTask();
        fileCleanup.fixFileHashes = task.run;

        const running = processor.process(
            jobOf(ScheduledJob.FIX_FILE_HASHES, 'repeat:f:1'),
        );
        await processor.process(
            jobOf(ScheduledJob.RECONCILE_STORAGE, 'repeat:r:1'),
        );
        task.finish();
        await running;

        expect(fileCleanup.reconcileStorage).toHaveBeenCalledTimes(1);
    });

    test('if the job names an unknown task, should skip it', async () => {
        const { processor } = setup();

        await expect(
            processor.process(jobOf('retired-task', 'repeat:x:1')),
        ).resolves.toBeUndefined();
    });

    test('should schedule every task and remove schedulers of unknown tasks', async () => {
        const { processor, queue } = setup([
            { key: ScheduledJob.APPLY_RETENTION, pattern: 'outdated' },
            { key: 'retired-task' },
        ]);

        await processor.onApplicationBootstrap();

        expect(queue.upsertJobScheduler).toHaveBeenCalledTimes(
            Object.keys(ScheduledJob).length,
        );
        expect(queue.upsertJobScheduler).toHaveBeenCalledWith(
            ScheduledJob.REQUEUE_LOST_COPIES,
            { pattern: '0 */10 * * * *' },
            expect.objectContaining({
                name: ScheduledJob.REQUEUE_LOST_COPIES,
            }),
        );
        expect(queue.removeJobScheduler).toHaveBeenCalledTimes(1);
        expect(queue.removeJobScheduler).toHaveBeenCalledWith('retired-task');
    });

    test('if a scheduler already has the pattern of its task, should leave it alone', async () => {
        const { processor, queue } = setup([
            {
                key: ScheduledJob.REQUEUE_LOST_COPIES,
                pattern: '0 */10 * * * *',
            },
        ]);

        await processor.onApplicationBootstrap();

        expect(queue.upsertJobScheduler).toHaveBeenCalledTimes(
            Object.keys(ScheduledJob).length - 1,
        );
        expect(queue.upsertJobScheduler).not.toHaveBeenCalledWith(
            ScheduledJob.REQUEUE_LOST_COPIES,
            expect.anything(),
            expect.anything(),
        );
    });

    test('if a scheduler cannot be written, should still schedule the other tasks', async () => {
        const { processor, queue } = setup();
        queue.upsertJobScheduler.mockRejectedValueOnce(new Error('collision'));

        await processor.onApplicationBootstrap();

        expect(queue.upsertJobScheduler).toHaveBeenCalledTimes(
            Object.keys(ScheduledJob).length,
        );
    });
});
