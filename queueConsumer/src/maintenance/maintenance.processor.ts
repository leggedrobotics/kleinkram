import { redis } from '@kleinkram/backend-common/consts';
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
import {
    Injectable,
    OnApplicationBootstrap,
    OnModuleDestroy,
} from '@nestjs/common';
import { CronExpression } from '@nestjs/schedule';
import { Redis } from 'ioredis';
import { AccessGroupExpiryProvider } from '../accessGroupExpiry/access-group-expiry.provider';
import { LostCopiesProvider } from '../file-copy/lost-copies.provider';
import { AttachmentIndexBackfillProvider } from '../file-processor/attachment-index-backfill.provider';
import { RecordingTimesBackfillProvider } from '../file-processor/recording-times-backfill.provider';
import { TopicStatsBackfillProvider } from '../file-processor/topic-stats-backfill.provider';
import { FileCleanupQueueProcessorProvider } from '../fileCleanup/file-cleanup-queue-processor.provider';
import logger from '../logger';
import { TraceJob } from '../tracing';
import { runWithLock } from './task-lock';

interface MaintenanceTask {
    /** Cron expression (5 or 6 fields), in the time zone of the process. */
    pattern: string;
    run: () => Promise<void>;
}

/** Enough slots that no task waits for another on the same replica. */
const MAINTENANCE_CONCURRENCY = Object.keys(ScheduledJob).length;

const KEEP_FINISHED_JOBS = 100;

/**
 * Runs the recurring jobs of the queue consumer. Each has a job scheduler in
 * the `maintenance` queue, so every run goes to one replica, however many
 * there are.
 */
@Processor(QueueName.MAINTENANCE, { concurrency: MAINTENANCE_CONCURRENCY })
@Injectable()
export class MaintenanceProcessor
    extends WorkerHost
    implements OnApplicationBootstrap, OnModuleDestroy
{
    private readonly tasks: Record<ScheduledJobName, MaintenanceTask>;
    private readonly lockClient = new Redis(redis);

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
     * Every replica makes sure each task has its scheduler on start. An
     * unchanged scheduler is left alone, so a start never re-adds a run that
     * is due or already done. Schedulers of tasks that no longer exist are
     * removed.
     */
    async onApplicationBootstrap(): Promise<void> {
        const schedulers = await this.maintenanceQueue.getJobSchedulers();
        const patterns = new Map(
            schedulers.map((scheduler) => [scheduler.key, scheduler.pattern]),
        );
        for (const name of Object.values(ScheduledJob)) {
            const { pattern } = this.tasks[name];
            if (patterns.get(name) === pattern) continue;
            await this.maintenanceQueue
                .upsertJobScheduler(
                    name,
                    { pattern },
                    {
                        name,
                        data: {},
                        opts: {
                            removeOnComplete: KEEP_FINISHED_JOBS,
                            removeOnFail: KEEP_FINISHED_JOBS,
                        },
                    },
                )
                .catch((error: unknown) => {
                    logger.error(
                        `Could not schedule ${name}: ${String(error)}`,
                    );
                });
        }
        for (const { key } of schedulers) {
            if (!key || key in this.tasks) continue;
            await this.maintenanceQueue.removeJobScheduler(key);
        }
    }

    /**
     * A lock per task keeps one run of it in progress at a time, across
     * replicas; a run that finds the lock taken is skipped.
     */
    @TraceJob()
    async process(job: TypedJob<ScheduledJobs>): Promise<void> {
        if (!Object.hasOwn(this.tasks, job.name)) {
            logger.warn(`Unknown maintenance task ${job.name}, skipping`);
            return;
        }
        const task = this.tasks[job.name];
        const ran = await runWithLock(
            this.lockClient,
            this.maintenanceQueue.toKey(`lock-${job.name}`),
            job.id ?? job.name,
            task.run,
            (error) => {
                logger.error(
                    `Lock of ${job.name} could not be renewed or released: ${String(error)}`,
                );
            },
        );
        if (!ran) {
            logger.debug(`${job.name} is still running, skipping this run`);
        }
    }

    async onModuleDestroy(): Promise<void> {
        await this.lockClient.quit();
    }

    @OnWorkerEvent('failed')
    onFailed(job: TypedJob<ScheduledJobs> | undefined, error: Error): void {
        logger.error(
            `Maintenance job ${job?.name ?? 'unknown'} failed: ${String(error)}`,
        );
    }
}
