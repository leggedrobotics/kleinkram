import {
    QueueName,
    ScheduledJob,
    ScheduledJobName,
    ScheduledJobs,
    TypedJob,
    TypedQueue,
} from '@kleinkram/backend-common/queues/contracts';
import {
    InjectQueue,
    OnWorkerEvent,
    Processor,
    WorkerHost,
} from '@nestjs/bullmq';
import { Injectable, OnApplicationBootstrap } from '@nestjs/common';
import { CronExpression } from '@nestjs/schedule';
import { AccessGroupExpiryProvider } from '../accessGroupExpiry/access-group-expiry.provider';
import { LostCopiesProvider } from '../file-copy/lost-copies.provider';
import { AttachmentIndexBackfillProvider } from '../file-processor/attachment-index-backfill.provider';
import { RecordingTimesBackfillProvider } from '../file-processor/recording-times-backfill.provider';
import { TopicStatsBackfillProvider } from '../file-processor/topic-stats-backfill.provider';
import { FileCleanupQueueProcessorProvider } from '../fileCleanup/file-cleanup-queue-processor.provider';
import logger from '../logger';
import { TraceJob } from '../tracing';

interface MaintenanceTask {
    /** Cron expression with seconds, in the time zone of the process. */
    pattern: string;
    run: () => Promise<void>;
}

/** Enough slots that no task waits for another on the same replica. */
const MAINTENANCE_CONCURRENCY = Object.keys(ScheduledJob).length;

const KEEP_FINISHED_JOBS = 100;

/** Orders by activation time, then by id for jobs activated in the same millisecond. */
const startedBefore = (
    a: Pick<TypedJob<ScheduledJobs>, 'id' | 'processedOn'>,
    b: Pick<TypedJob<ScheduledJobs>, 'id' | 'processedOn'>,
): boolean => {
    const aStart = a.processedOn ?? 0;
    const bStart = b.processedOn ?? 0;
    if (aStart !== bStart) return aStart < bStart;
    return (a.id ?? '') < (b.id ?? '');
};

/**
 * Runs the recurring jobs of the queue consumer. Each has a job scheduler in
 * the `maintenance` queue, so every run goes to one replica, however many
 * there are.
 */
@Processor(QueueName.MAINTENANCE, { concurrency: MAINTENANCE_CONCURRENCY })
@Injectable()
export class MaintenanceProcessor
    extends WorkerHost
    implements OnApplicationBootstrap
{
    private readonly tasks: Record<ScheduledJobName, MaintenanceTask>;

    constructor(
        @InjectQueue(QueueName.MAINTENANCE)
        private readonly maintenanceQueue: TypedQueue<ScheduledJobs>,
        accessGroupExpiry: AccessGroupExpiryProvider,
        fileCleanup: FileCleanupQueueProcessorProvider,
        recordingTimesBackfill: RecordingTimesBackfillProvider,
        topicStatsBackfill: TopicStatsBackfillProvider,
        attachmentIndexBackfill: AttachmentIndexBackfillProvider,
        lostCopies: LostCopiesProvider,
    ) {
        super();
        this.tasks = {
            [ScheduledJob.EXPIRE_GROUP_MEMBERSHIPS]: {
                pattern: CronExpression.EVERY_4_HOURS,
                run: () => accessGroupExpiry.removeExpiredAccessGroups(),
            },
            [ScheduledJob.RECORDING_TIMES_BACKFILL]: {
                pattern: CronExpression.EVERY_HOUR,
                run: () => recordingTimesBackfill.backfillRecordingTimes(),
            },
            [ScheduledJob.TOPIC_STATS_BACKFILL]: {
                pattern: CronExpression.EVERY_HOUR,
                run: () => topicStatsBackfill.backfillTopicStats(),
            },
            [ScheduledJob.ATTACHMENT_INDEX_BACKFILL]: {
                pattern: CronExpression.EVERY_HOUR,
                run: () => attachmentIndexBackfill.backfillAttachmentIndex(),
            },
            [ScheduledJob.REQUEUE_LOST_COPIES]: {
                pattern: CronExpression.EVERY_10_MINUTES,
                run: () => lostCopies.requeueLostCopies(),
            },
            [ScheduledJob.CLEANUP_FAILED_UPLOADS]: {
                pattern: CronExpression.EVERY_DAY_AT_1AM,
                run: () => fileCleanup.cleanupFailedUploads(),
            },
            [ScheduledJob.RECONCILE_STORAGE]: {
                pattern: CronExpression.EVERY_DAY_AT_2AM,
                run: () => fileCleanup.reconcileStorage(),
            },
            [ScheduledJob.FIX_FILE_HASHES]: {
                pattern: CronExpression.EVERY_DAY_AT_3AM,
                run: () => fileCleanup.fixFileHashes(),
            },
            [ScheduledJob.APPLY_RETENTION]: {
                pattern: CronExpression.EVERY_DAY_AT_5AM,
                run: () => fileCleanup.applyRetention(),
            },
        };
    }

    /**
     * Every replica writes the same schedulers on start; a scheduler is kept
     * once per name. Schedulers of tasks that no longer exist are removed.
     */
    async onApplicationBootstrap(): Promise<void> {
        for (const [name, { pattern }] of Object.entries(this.tasks)) {
            await this.maintenanceQueue.upsertJobScheduler(
                name as ScheduledJobName,
                { pattern },
                {
                    name: name as ScheduledJobName,
                    data: {},
                    opts: {
                        removeOnComplete: KEEP_FINISHED_JOBS,
                        removeOnFail: KEEP_FINISHED_JOBS,
                    },
                },
            );
        }
        const schedulers = await this.maintenanceQueue.getJobSchedulers();
        for (const scheduler of schedulers) {
            if (!scheduler.key || scheduler.key in this.tasks) continue;
            await this.maintenanceQueue.removeJobScheduler(scheduler.key);
        }
    }

    @TraceJob()
    async process(job: TypedJob<ScheduledJobs>): Promise<void> {
        // Of the active jobs of one task, the one that became active first
        // runs it and the others skip, so one run of a task is in progress
        // at a time.
        const active = await this.maintenanceQueue.getActive();
        if (
            active.some(
                (other) =>
                    other.name === job.name &&
                    other.id !== job.id &&
                    startedBefore(other, job),
            )
        ) {
            logger.debug(`${job.name} is still running, skipping this run`);
            return;
        }
        await this.tasks[job.name].run();
    }

    @OnWorkerEvent('failed')
    onFailed(job: TypedJob<ScheduledJobs> | undefined, error: Error): void {
        logger.error(
            `Maintenance job ${job?.name ?? 'unknown'} failed: ${String(error)}`,
        );
    }
}
