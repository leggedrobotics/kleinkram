import { redis } from '@kleinkram/backend-common/consts';
import {
    QueueName,
    ScheduledJob,
    ScheduledJobName,
    ScheduledJobs,
    TypedJob,
    TypedQueue,
} from '@kleinkram/backend-common/queues/contracts';
import { runWithLock } from '@kleinkram/backend-common/queues/task-lock';
import { InjectQueue, OnWorkerEvent, Processor } from '@nestjs/bullmq';
import {
    Injectable,
    OnApplicationBootstrap,
    OnApplicationShutdown,
    OnModuleInit,
} from '@nestjs/common';
import { CronExpression } from '@nestjs/schedule';
import type { JobSchedulerJson, JobSchedulerTemplateOptions } from 'bullmq';
import { Redis } from 'ioredis';
import { AccessGroupExpiryProvider } from '../accessGroupExpiry/access-group-expiry.provider';
import { LostCopiesProvider } from '../file-copy/lost-copies.provider';
import { AttachmentIndexBackfillProvider } from '../file-processor/attachment-index-backfill.provider';
import { RecordingTimesBackfillProvider } from '../file-processor/recording-times-backfill.provider';
import { TopicStatsBackfillProvider } from '../file-processor/topic-stats-backfill.provider';
import { FileCleanupQueueProcessorProvider } from '../fileCleanup/file-cleanup-queue-processor.provider';
import logger from '../logger';
import { TraceJob } from '../tracing';
import { LoggedWorkerHost } from '../worker-host';

interface MaintenanceTask {
    /** Cron expression (5 or 6 fields), in the time zone of the process. */
    pattern: string;
    run: () => Promise<void>;
}

/** Enough slots that no task waits for another on the same replica. */
const MAINTENANCE_CONCURRENCY = Object.keys(ScheduledJob).length;

const TEMPLATE_OPTIONS: JobSchedulerTemplateOptions = {
    removeOnComplete: 100,
    removeOnFail: 100,
};

const hasTemplate = (scheduler: JobSchedulerJson): boolean =>
    scheduler.template?.opts?.removeOnComplete ===
        TEMPLATE_OPTIONS.removeOnComplete &&
    scheduler.template?.opts?.removeOnFail === TEMPLATE_OPTIONS.removeOnFail;

/**
 * Runs the recurring jobs of the queue consumer. Each has a job scheduler in
 * the `maintenance` queue, so every run goes to one replica, however many
 * there are.
 */
@Processor(QueueName.MAINTENANCE, { concurrency: MAINTENANCE_CONCURRENCY })
@Injectable()
export class MaintenanceProcessor
    extends LoggedWorkerHost
    implements OnModuleInit, OnApplicationBootstrap, OnApplicationShutdown
{
    private readonly tasks: Record<ScheduledJobName, MaintenanceTask>;
    private lockClient: Redis | undefined;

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

    onModuleInit(): void {
        this.lockClient = new Redis(redis);
    }

    /**
     * Every replica makes sure each task has its scheduler on start. A
     * scheduler with the current pattern and template is left alone, so a
     * start never re-adds a run that is due or already done. Schedulers
     * without a task are removed. A failure is logged and does not stop the
     * start; the next start tries again.
     */
    async onApplicationBootstrap(): Promise<void> {
        try {
            await this.syncSchedulers();
        } catch (error) {
            logger.error(
                `Could not set up the maintenance schedulers: ${String(error)}`,
            );
        }
    }

    private async syncSchedulers(): Promise<void> {
        const existing = await this.maintenanceQueue.getJobSchedulers();
        const schedulers = new Map(
            existing.map((scheduler) => [scheduler.key, scheduler]),
        );
        for (const name of Object.values(ScheduledJob)) {
            const { pattern } = this.tasks[name];
            const current = schedulers.get(name);
            if (current?.pattern === pattern && hasTemplate(current)) continue;
            await this.maintenanceQueue
                .upsertJobScheduler(
                    name,
                    { pattern },
                    { name, data: {}, opts: TEMPLATE_OPTIONS },
                )
                .catch((error: unknown) => {
                    logger.error(
                        `Could not schedule ${name}: ${String(error)}`,
                    );
                });
        }
        for (const key of schedulers.keys()) {
            if (key in this.tasks) continue;
            await this.maintenanceQueue
                .removeJobScheduler(key)
                .catch((error: unknown) => {
                    logger.error(
                        `Could not remove the scheduler ${key}: ${String(error)}`,
                    );
                });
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
        if (!this.lockClient) {
            throw new Error('The maintenance lock client is not connected');
        }
        const ran = await runWithLock(
            this.lockClient,
            this.maintenanceQueue.toKey(`lock-${job.name}`),
            this.tasks[job.name].run,
            (error) => {
                logger.error(`Lock of ${job.name}: ${String(error)}`);
            },
        );
        if (!ran) {
            logger.debug(`${job.name} is still running, skipping this run`);
        }
    }

    /** Runs after the workers have closed, so running tasks keep their lock. */
    async onApplicationShutdown(): Promise<void> {
        await this.lockClient?.quit();
    }

    @OnWorkerEvent('failed')
    onFailed(job: TypedJob<ScheduledJobs> | undefined, error: Error): void {
        logger.error(
            `Maintenance job ${job?.name ?? 'unknown'} failed: ${String(error)}`,
        );
    }
}
