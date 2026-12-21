import type {
    ScheduledJobs,
    TypedJob,
    TypedQueue,
} from '@kleinkram/backend-common/queues/contracts';
import { ScheduledJob } from '@kleinkram/backend-common/queues/contracts';
import type { AccessGroupExpiryProvider } from '../src/accessGroupExpiry/access-group-expiry.provider';
import type { LostCopiesProvider } from '../src/file-copy/lost-copies.provider';
import type { AttachmentIndexBackfillProvider } from '../src/file-processor/attachment-index-backfill.provider';
import type { RecordingTimesBackfillProvider } from '../src/file-processor/recording-times-backfill.provider';
import type { TopicStatsBackfillProvider } from '../src/file-processor/topic-stats-backfill.provider';
import type { FileCleanupQueueProcessorProvider } from '../src/fileCleanup/file-cleanup-queue-processor.provider';
import { MaintenanceProcessor } from '../src/maintenance/maintenance.processor';

// The queue consumer logger ships to Loki, keep it out of unit tests.
jest.mock('../src/logger', () => ({
    /* eslint-disable-next-line @typescript-eslint/naming-convention */
    __esModule: true,
    default: { error: jest.fn(), debug: jest.fn() },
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

const jobOf = (name: string, id: string, processedOn = 1000): ScheduledJobOf =>
    ({ name, id, processedOn, data: {} }) as unknown as ScheduledJobOf;

const setup = (
    active: ScheduledJobOf[] = [],
    schedulers: { key: string }[] = [],
) => {
    const queue = {
        getActive: jest.fn(() => Promise.resolve(active)),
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
    test('should run the task named by the job', async () => {
        const { processor, lostCopies, fileCleanup } = setup();

        await processor.process(
            jobOf(ScheduledJob.REQUEUE_LOST_COPIES, 'repeat:a:1'),
        );

        expect(lostCopies.requeueLostCopies).toHaveBeenCalledTimes(1);
        expect(fileCleanup.reconcileStorage).not.toHaveBeenCalled();
    });

    test('if the previous run of a task is still active, should skip this run', async () => {
        const previous = jobOf(ScheduledJob.RECONCILE_STORAGE, 'repeat:r:1');
        const current = jobOf(
            ScheduledJob.RECONCILE_STORAGE,
            'repeat:r:2',
            2000,
        );
        const { processor, fileCleanup } = setup([previous, current]);

        await processor.process(current);

        expect(fileCleanup.reconcileStorage).not.toHaveBeenCalled();
    });

    test('if two jobs of a task are active together, should run the task exactly once', async () => {
        const recovered = jobOf(
            ScheduledJob.APPLY_RETENTION,
            'repeat:a:1',
            2000,
        );
        const due = jobOf(ScheduledJob.APPLY_RETENTION, 'repeat:a:2', 1000);
        const { processor, fileCleanup } = setup([recovered, due]);

        await Promise.all([
            processor.process(recovered),
            processor.process(due),
        ]);

        expect(fileCleanup.applyRetention).toHaveBeenCalledTimes(1);
    });

    test('if two jobs of a task became active in the same millisecond, should run the task exactly once', async () => {
        const first = jobOf(ScheduledJob.APPLY_RETENTION, 'repeat:a:1');
        const second = jobOf(ScheduledJob.APPLY_RETENTION, 'repeat:a:2');
        const { processor, fileCleanup } = setup([first, second]);

        await Promise.all([
            processor.process(first),
            processor.process(second),
        ]);

        expect(fileCleanup.applyRetention).toHaveBeenCalledTimes(1);
    });

    test('should run a task while another task is active', async () => {
        const other = jobOf(ScheduledJob.FIX_FILE_HASHES, 'repeat:f:1');
        const current = jobOf(ScheduledJob.RECONCILE_STORAGE, 'repeat:r:1');
        const { processor, fileCleanup } = setup([other, current]);

        await processor.process(current);

        expect(fileCleanup.reconcileStorage).toHaveBeenCalledTimes(1);
    });

    test('should schedule every task and remove schedulers of unknown tasks', async () => {
        const { processor, queue } = setup(
            [],
            [{ key: ScheduledJob.APPLY_RETENTION }, { key: 'retired-task' }],
        );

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
});
