import { ActionEntity } from '@kleinkram/backend-common/entities/action/action.entity';
import { WorkerEntity } from '@kleinkram/backend-common/entities/worker/worker.entity';
import {
    ActionJobs,
    actionQueueName,
    enqueue,
    QueueName,
    TriggerJob,
    TriggerJobs,
    TypedJob,
    TypedQueue,
} from '@kleinkram/backend-common/queues/contracts';
import { actionCompletedJobId } from '@kleinkram/backend-common/queues/job-ids';
import { transitionAction } from '@kleinkram/backend-common/services/action-state-transition';
import {
    ActionSeverity,
    ActionState,
    ActionStateCause,
    ArtifactState,
    StateCauseError,
    stateCauseOfError,
    TERMINAL_ACTION_STATES,
} from '@kleinkram/shared';
import {
    InjectQueue,
    OnWorkerEvent,
    Processor,
    WorkerHost,
} from '@nestjs/bullmq';
import {
    Injectable,
    OnApplicationBootstrap,
    OnModuleInit,
} from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import os from 'node:os';
import { Repository } from 'typeorm';
import logger from '../logger';
import { TraceJob } from '../tracing';
import { HardwareDependencyError } from './helper/hardware-dependency-error';
import { createWorker, getDiskSpace } from './helper/hardware-detect';
import { ActionManagerService } from './services/action-manager.service';

/** The job of an action has the uuid of the action as its id. */
const jobIdOf = (job: ActionJob): string => job.id ?? job.data.uuid;

/**
 * The ActionQueueProcessor class is responsible for processing
 * actions that are submitted to its action queue. It listens for
 * new jobs in the queue and processes them using the ActionController.
 *
 * The processor checks the runtime requirements of the job and
 * reschedules the job if the current processing environment does
 * not meet the requirements.
 *
 * The ActionQueueProcessor designed to run in a distributed environment,
 * where multiple instances of the processor can run concurrently. However,
 * as the ActionController which is used to process the jobs
 * connects to the local Docker daemon, it is recommended to run only one
 * instance of the processor per machine.
 *
 */
type ActionJob = TypedJob<ActionJobs>;

// The worker starts once `onModuleInit` has registered this machine.
@Processor(actionQueueName(os.hostname()), { concurrency: 1, autorun: false })
@Injectable()
export class ActionQueueProcessorProvider
    extends WorkerHost
    implements OnModuleInit, OnApplicationBootstrap
{
    private workerEntity: WorkerEntity | undefined;

    constructor(
        @InjectQueue(actionQueueName(os.hostname()))
        private readonly analysisQueue: TypedQueue<ActionJobs>,
        @InjectQueue(QueueName.TRIGGERS)
        private readonly triggerQueue: TypedQueue<TriggerJobs>,
        @InjectRepository(ActionEntity)
        private actionRepository: Repository<ActionEntity>,
        private actionController: ActionManagerService,
        @InjectRepository(WorkerEntity)
        private workerRepository: Repository<WorkerEntity>,
    ) {
        super();
    }

    async onModuleInit(): Promise<void> {
        logger.debug('Setting hardware capabilities...');

        const potentialWorker = await createWorker(this.workerRepository);

        let worker = await this.workerRepository.findOne({
            where: { hostname: potentialWorker.hostname },
        });
        if (worker) {
            worker.reachable = true;
            worker.lastSeen = new Date();
            worker.identifier = potentialWorker.identifier;
            worker = await this.workerRepository.save(worker);
        } else {
            worker = await this.workerRepository.save(potentialWorker);
        }
        this.workerEntity = worker;
        logger.debug('Connecting to Redis...');
        await this.analysisQueue.waitUntilReady().catch((error: unknown) => {
            logger.error('Failed to connect to Redis:', error);
            throw error;
        });
        logger.debug('Connected to Redis');
    }

    onApplicationBootstrap(): void {
        this.worker.run().catch((error: unknown) => {
            logger.error(`Action worker stopped: ${String(error)}`);
        });
    }

    @TraceJob()
    async process(job: ActionJob): Promise<boolean> {
        const action = await this.actionRepository.findOneOrFail({
            where: { uuid: job.data.uuid },
            relations: {
                template: true,

                mission: {
                    project: true,
                },

                creator: true,
                worker: true,
            },
        });

        if (this.workerEntity === undefined || action.worker === undefined) {
            logger.error('Worker not found');
            throw new StateCauseError({
                code: ActionStateCause.WORKER_NOT_FOUND,
            });
        }
        if (this.workerEntity.uuid !== action.worker.uuid) {
            await this.actionRepository
                .createQueryBuilder()
                .update()
                .set({ worker: { uuid: this.workerEntity.uuid } })
                .where('uuid = :uuid', { uuid: action.uuid })
                .execute();
            logger.warn(
                `Action ${action.uuid} reassigned to worker ${this.workerEntity.identifier}`,
            );
        }
        return await this.actionController.processAction(action);
    }

    @OnWorkerEvent('active')
    onActive(job: ActionJob): void {
        logger.debug(`Processing job ${jobIdOf(job)} of type ${job.name}.`);
    }

    @OnWorkerEvent('completed')
    async onCompleted(job: ActionJob): Promise<void> {
        logger.debug(`Job ${jobIdOf(job)} of type ${job.name} completed.`);
        // Worker events do not wait for their handler, so its errors end here.
        try {
            await this.markJobAsCompleted(job);
            await this.announceCompletion(job);
        } catch (error) {
            logger.error(
                `Could not finish job ${jobIdOf(job)}: ${String(error)}`,
            );
        }
    }

    @OnWorkerEvent('failed')
    async onFailed(job: ActionJob | undefined, error: unknown): Promise<void> {
        if (!job) return;
        logger.error(
            `Error processing job ${jobIdOf(job)} of type ${job.name}. Error handled by ${os.hostname()}`,
        );
        // Worker events do not wait for their handler, so its errors end here.
        try {
            if (error instanceof HardwareDependencyError) {
                await this.handleHardwareDependencyError(job, error);
                return;
            }
            const normalizedError =
                error instanceof Error ? error : new Error(String(error));
            await this.handleUnexpectedError(job, normalizedError);
        } catch (handlerError) {
            logger.error(
                `Could not handle the failure of job ${jobIdOf(job)}: ${String(handlerError)}`,
            );
        }
    }

    /**
     * Handle errors that occur when the job has unmet hardware dependencies.
     *
     * If the job has attempts left, the job is retried. Otherwise, the job is
     * removed from the queue and the action is marked as failed.
     *
     * @param job The job that failed
     * @param error The HardwareDependencyError that caused the job to fail
     * @private
     */
    private async handleHardwareDependencyError(
        job: ActionJob,
        error: HardwareDependencyError,
    ): Promise<void> {
        const hasAttemptLeft = job.attemptsMade < (job.opts.attempts ?? 0);
        if (!hasAttemptLeft) {
            await this.handleUnexpectedError(job, error);
            return;
        }

        // retry the job
        logger.debug(
            `Retrying job ${jobIdOf(job)} of type ${job.name} (attempt ${job.attemptsMade.toString()} of ${job.opts.attempts?.toString() ?? '0'}).\n`,
        );

        // update the state of the action in the database
        // the action may have been deleted in the meantime, which is not an error
        const action = await this.actionRepository.findOne({
            where: { uuid: jobIdOf(job) },
        });
        if (action === null) {
            logger.debug(
                `Action ${jobIdOf(job)} no longer exists (likely deleted). Skipping retry state update.`,
            );
            return;
        }
        await transitionAction(this.actionRepository.manager, action.uuid, {
            state: ActionState.PENDING,
            cause: {
                code: ActionStateCause.WAITING_FOR_RESOURCES,
                message: error.message,
            },
        });
    }

    /**
     * Handle unexpected errors that occur during the processing of the job.
     * This includes errors that are not related to hardware dependencies,
     * such as errors connecting to the Docker daemon, etc.
     *
     * @param job The job that failed
     * @param error The error that caused the job to fail
     * @private
     */
    private async handleUnexpectedError(
        job: ActionJob,
        error: Error,
    ): Promise<void> {
        // unmet hardware requirements or other error
        // remove the job from the queue and don't retry
        await job.remove();

        logger.error(
            `Job ${jobIdOf(job)} of type ${job.name} failed with error: ${error.message}.`,
        );
        logger.error(error.stack);
        try {
            // update the state of the action in the database
            // the action may have been deleted concurrently, which is not an error
            const action = await this.actionRepository.findOne({
                where: { uuid: jobIdOf(job) },
            });
            if (action === null) {
                logger.debug(
                    `Action ${jobIdOf(job)} no longer exists (likely deleted). Skipping state update.`,
                );
                return;
            }

            // A canceled action also ends up here, as the error that
            // stopped it; it stays canceled.
            await transitionAction(this.actionRepository.manager, action.uuid, {
                state: ActionState.FAILED,
                cause: stateCauseOfError(error),
                unlessIn: [ActionState.CANCELED],
                set: {
                    severity: ActionSeverity.ERROR,
                    // Before a container ran there was nothing to upload, and
                    // the action page says so; ERROR would claim an upload failed.
                    ...(action.actionContainerStartedAt && {
                        artifacts: ArtifactState.ERROR,
                    }),
                },
            });
        } catch (error_: unknown) {
            logger.error(
                `Failed to update action state in database: ${(error_ as { message: string }).message}`,
            );
        }
        await this.announceCompletion(job);
    }

    /**
     * Hands the finished action to the completion triggers of its mission.
     *
     * Announced when the queue job ends, because only then are the artifacts
     * uploaded and the follow-up can download them.
     */
    private async announceCompletion(job: ActionJob): Promise<void> {
        const actionUuid = jobIdOf(job);
        try {
            await enqueue(
                this.triggerQueue,
                TriggerJob.ACTION_COMPLETED,
                { actionUuid },
                {
                    jobId: actionCompletedJobId(actionUuid),
                    attempts: 3,
                    backoff: { type: 'exponential', delay: 30_000 },
                    removeOnComplete: 100,
                    removeOnFail: 100,
                },
            );
        } catch (error: unknown) {
            logger.error(
                `Failed to announce completion of action ${actionUuid}: ${String(error)}`,
            );
        }
    }

    /**
     * Mark the job as completed in the database.
     *
     * @param job The job that was completed
     * @private
     */
    private async markJobAsCompleted(job: ActionJob): Promise<void> {
        // update the state of the action in the database
        // the action may already be gone: a canceled action reaches a
        // terminal state before this hook runs and the user is free to delete
        // it right away, so a missing row is expected and not an error
        const action = await this.actionRepository.findOne({
            where: { uuid: jobIdOf(job) },
        });
        if (action === null) {
            logger.debug(
                `Action ${jobIdOf(job)} no longer exists (likely deleted). Skipping completion update.`,
            );
            return;
        }

        if (action.executionEndedAt) {
            await this.actionRepository.update(
                { uuid: action.uuid },
                { executionEndedAt: new Date() },
            );
        }

        // keep a state that is already final (e.g. FAILED or CANCELED);
        // only a non-terminal action is promoted to DONE
        await transitionAction(this.actionRepository.manager, action.uuid, {
            state: ActionState.DONE,
            cause: { code: ActionStateCause.COMPLETED },
            unlessIn: TERMINAL_ACTION_STATES,
        });
    }

    @Cron(CronExpression.EVERY_MINUTE)
    async healthCheck(): Promise<void> {
        return this.workerRepository.manager.transaction(async (manager) => {
            if (this.workerEntity === undefined) {
                logger.error('Worker not found');
                throw new Error('Worker not found');
            }

            const worker = await manager.findOneOrFail(WorkerEntity, {
                where: { uuid: this.workerEntity.uuid },
            });
            worker.lastSeen = new Date();
            worker.reachable = true;
            worker.storage = await getDiskSpace();
            this.workerEntity = await manager.save(worker);
        });
    }
}
