import { runOutsideApiKey } from '@backend-common/auth/key-scope-context';
import { redis } from '@backend-common/consts';
import { ActionTemplateEntity } from '@backend-common/entities/action/action-template.entity';
import { ActionEntity } from '@backend-common/entities/action/action.entity';
import { MissionEntity } from '@backend-common/entities/mission/mission.entity';
import { UserEntity } from '@backend-common/entities/user/user.entity';
import { WorkerEntity } from '@backend-common/entities/worker/worker.entity';
import { DependencyUnavailableException } from '@backend-common/exceptions/dependency-unavailable.exception';
import {
    ACTION_CANCELLATION_CHANNEL,
    ActionJobs,
    actionQueueName,
    createQueue,
    TypedQueue,
} from '@backend-common/queues/contracts';
import { actionJobId } from '@backend-common/queues/job-ids';
import { addActionQueue } from '@backend-common/scheduling-logic';
import { transitionAction } from '@backend-common/services/action-state-transition';
import {
    ActionSeverity,
    ActionState,
    ActionStateCause,
    ActionTriggerSource,
    rightsRequiredToRunAction,
    UserRole,
} from '@kleinkram/shared';
import {
    ConflictException,
    Injectable,
    Logger,
    NotFoundException,
    OnModuleDestroy,
    OnModuleInit,
} from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { InjectMetric } from '@willsoto/nestjs-prometheus';
import { Redis } from 'ioredis';
import { Gauge } from 'prom-client';
import { EntityManager, LessThan, Repository } from 'typeorm';
import { AccessControlService } from '../access-control/access-control.service';
import { TemplateAccessService } from '../access-control/template-access.service';
import {
    LOKI_RETRY_AFTER_SECONDS,
    LokiHealthService,
} from '../loki-health/loki-health.service';

/**
 * Per-run values that are not derivable from the template.
 *
 * An ordinary action leaves them unset and inherits everything from its
 * template.
 */
export interface ActionDispatchOverrides {
    /** Object key of the script to run, see {@link ActionEntity.scriptObject}. */
    scriptObject?: string;
    /** Runtime budget in hours; must not exceed the template's. */
    maxRuntimeHours?: number;
    /** File the action works on, handed to the container as `KLEINKRAM_FILE_UUID`. */
    fileUuid?: string;
    /**
     * Action whose completion started this one, handed to the container as
     * `KLEINKRAM_UPSTREAM_ACTION_UUID`.
     */
    upstreamActionUuid?: string;
    /** See {@link ActionEntity.pipelineDepth}. */
    pipelineDepth?: number;
}

@Injectable()
export class ActionDispatcherService implements OnModuleInit, OnModuleDestroy {
    private readonly logger = new Logger(ActionDispatcherService.name);
    private actionQueues: Record<string, TypedQueue<ActionJobs>> = {};
    private redisPublisher!: Redis;

    constructor(
        @InjectRepository(ActionEntity)
        private actionRepository: Repository<ActionEntity>,
        @InjectRepository(ActionTemplateEntity)
        private actionTemplateRepository: Repository<ActionTemplateEntity>,
        @InjectRepository(WorkerEntity)
        private workerRepository: Repository<WorkerEntity>,
        @InjectMetric('backend_online_workers')
        private onlineWorkers: Gauge,
        @InjectMetric('backend_pending_jobs')
        private pendingJobs: Gauge,
        @InjectMetric('backend_active_jobs')
        private activeJobs: Gauge,
        @InjectMetric('backend_completed_jobs')
        private completedJobs: Gauge,
        @InjectMetric('backend_failed_jobs')
        private failedJobs: Gauge,
        private accessControlService: AccessControlService,
        private templateAccessService: TemplateAccessService,
        private lokiHealthService: LokiHealthService,
    ) {}

    async onModuleInit(): Promise<void> {
        this.redisPublisher = new Redis(redis);
        const availableWorkers = await this.workerRepository.find({
            where: { reachable: true },
        });

        this.actionQueues = {};

        // Initialize queues for all reachable workers
        try {
            await Promise.all(
                availableWorkers.map(async (worker) => {
                    const queue = createQueue<ActionJobs>(
                        actionQueueName(worker.identifier),
                    );
                    this.actionQueues[worker.identifier] = queue;
                    await queue.waitUntilReady();
                }),
            );
            this.logger.log('Action Queues initialized');
        } catch (error) {
            this.logger.error('Failed to initialize action queues', error);
        }

        // Update metrics immediately
        this.onlineWorkers.set({}, availableWorkers.length);
    }

    async onModuleDestroy(): Promise<void> {
        await this.redisPublisher.quit();
        await Promise.all(
            Object.values(this.actionQueues).map((queue) => queue.close()),
        );
    }

    /**
     * Core dispatch logic: Creates entity and schedules it on the worker's queue
     */
    async dispatch(
        templateUuid: string,
        mission: MissionEntity,
        creator: UserEntity,
        triggerSource: ActionTriggerSource = ActionTriggerSource.MANUAL,
        triggerUuid?: string,
        overrides: ActionDispatchOverrides = {},
    ): Promise<string> {
        const template = await this.actionTemplateRepository.findOneOrFail({
            where: { uuid: templateUuid },
        });

        const canAccess = await this.accessControlService.canAccessMission(
            {
                uuid: creator.uuid,
                role: creator.role ?? UserRole.USER,
            },
            mission,
            // Running an action is a write operation: Write at least, more if
            // the template asks for it.
            rightsRequiredToRunAction(template.accessRights),
        );

        if (!canAccess) {
            this.logger.error(
                `[Dispatch] Access denied for user ${creator.uuid}`,
            );
            throw new ConflictException(
                'Creator no longer has access to this mission',
            );
        }

        const creatorAccount = {
            uuid: creator.uuid,
            role: creator.role ?? UserRole.USER,
        };
        // the creator's own rights decide, not the key the request came with
        if (
            !(await runOutsideApiKey(() =>
                this.templateAccessService.canUse(creatorAccount, template),
            ))
        ) {
            this.logger.error(
                `[Dispatch] Template ${template.uuid} not visible to user ${creator.uuid}`,
            );
            throw new ConflictException(
                'Creator can no longer see this action template',
            );
        }

        // Action logs are only readable through Loki, so a run dispatched while
        // Loki is down would lose its logs. Reject up front rather than
        // producing a run nobody can debug.
        if (!(await this.lokiHealthService.waitUntilReady())) {
            this.logger.error(
                'Refusing to dispatch action: Loki is not reachable',
            );
            // The retry delay is not spelled out here: it travels in
            // `Retry-After` and each client renders it in its own words.
            throw new DependencyUnavailableException(
                'Loki',
                'The action log store (Loki) is not ready yet, so this action ' +
                    'would run without retrievable logs. Nothing is wrong with ' +
                    'the action itself.',
                LOKI_RETRY_AFTER_SECONDS,
            );
        }

        // Deleting a mission locks it exclusively and refuses while an action
        // runs. The shared lock here orders the two: either the deletion
        // sees this action, or the action sees the mission is gone.
        const action = await this.actionRepository.manager.transaction(
            async (manager) => {
                const liveMission = await manager.findOne(MissionEntity, {
                    where: { uuid: mission.uuid },
                    select: { uuid: true },
                    lock: { mode: 'pessimistic_read' },
                });
                if (!liveMission) {
                    throw new NotFoundException('Mission not found');
                }
                const saved = await manager.save(
                    manager.create(ActionEntity, {
                        mission,
                        creator,
                        state: ActionState.PENDING,
                        template,
                        triggerSource,
                        triggerUuid,
                        scriptObject: overrides.scriptObject,
                        maxRuntimeHours: overrides.maxRuntimeHours,
                        ...(overrides.fileUuid
                            ? { fileUuid: overrides.fileUuid }
                            : {}),
                        ...(overrides.upstreamActionUuid
                            ? {
                                  upstreamActionUuid:
                                      overrides.upstreamActionUuid,
                              }
                            : {}),
                        pipelineDepth: overrides.pipelineDepth ?? 0,
                    }),
                );
                await transitionAction(manager, saved.uuid, {
                    state: ActionState.PENDING,
                    cause: { code: ActionStateCause.SUBMITTED },
                    actorUuid: creator.uuid,
                });
                return saved;
            },
        );

        try {
            const runtimeRequirements = {
                cpuCores: template.cpuCores,
                cpuMemory: template.cpuMemory,
                gpuMemory: template.gpuMemory,
                maxRuntime: overrides.maxRuntimeHours ?? template.maxRuntime,
            };

            // Try to queue
            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
            let queued = await addActionQueue(
                action,
                runtimeRequirements,
                this.workerRepository,
                this.actionRepository,
                this.actionQueues,
                this.logger,
            );

            // If failed, try to refresh workers and retry
            if (!queued) {
                this.logger.warn(
                    'Queue rejection, attempting to refresh workers and retry...',
                );
                await this.healthCheck();
                // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
                queued = await addActionQueue(
                    action,
                    runtimeRequirements,
                    this.workerRepository,
                    this.actionRepository,
                    this.actionQueues,
                    this.logger,
                );
            }

            if (!queued) throw new Error('Queue rejection');

            this.logger.log(
                `Action ${action.uuid} dispatched for mission ${mission.uuid}`,
            );
            return action.uuid;
        } catch (error) {
            this.logger.error(`Failed to queue action ${action.uuid}`, error);
            // Scheduling may already have said why (no worker with the
            // hardware); that is more useful than the generic queue error.
            await transitionAction(this.actionRepository.manager, action.uuid, {
                state: ActionState.UNPROCESSABLE,
                cause: { code: ActionStateCause.QUEUE_ERROR },
                unlessIn: [ActionState.UNPROCESSABLE],
                set: { severity: ActionSeverity.ERROR },
            });
            throw new ConflictException('No worker available');
        }
    }

    /**
     * Stops a running action by removing it from the specific worker queue
     *
     * @param actorUuid the user who canceled it, recorded in its history
     */
    async stopAction(actionRunId: string, actorUuid?: string): Promise<void> {
        let actionIdentifier: string | undefined;

        await this.actionRepository.manager.transaction(
            async (manager: EntityManager): Promise<void> => {
                const action = await manager.findOne(ActionEntity, {
                    where: { uuid: actionRunId },
                    relations: {
                        worker: true,
                    },
                });

                if (!action) throw new NotFoundException('Action not found');

                await transitionAction(manager, action.uuid, {
                    state: ActionState.CANCELED,
                    cause: { code: ActionStateCause.CANCELED_BY_USER },
                    actorUuid,
                });
                actionIdentifier = action.worker?.identifier;
            },
        );

        // An action without a worker has no job in any queue.
        if (actionIdentifier !== undefined)
            await this.removeJob(actionIdentifier, actionRunId);

        await this.redisPublisher.publish(
            ACTION_CANCELLATION_CHANNEL,
            actionRunId,
        );
        this.logger.log(`Action ${actionRunId} stopped successfully`);
    }

    private async removeJob(
        workerIdentifier: string,
        actionRunId: string,
    ): Promise<void> {
        const queue = this.actionQueues[workerIdentifier];
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        if (!queue) throw new ConflictException('Worker queue not active');

        const job = await queue.getJob(actionJobId(actionRunId));
        if (job) {
            try {
                await job.remove();
            } catch (error) {
                this.logger.warn(
                    `Could not remove job ${actionRunId} from queue (it may be currently active): ${error instanceof Error ? error.message : String(error)}`,
                );
            }
        } else {
            this.logger.warn(
                `Job ${actionRunId} not found in queue to stop, publishing cancel event anyway`,
            );
        }
    }

    /**
     * Checks for unreachable workers and re-queues their pending jobs
     */
    @Cron(CronExpression.EVERY_30_SECONDS)
    async healthCheck() {
        // Find workers that have timed out
        const workers = await this.workerRepository.find({
            where: {
                reachable: true,
                lastSeen: LessThan(new Date(Date.now() - 2 * 60 * 1000)),
            },
        });

        await Promise.all(
            workers.map(async (worker) => {
                this.logger.warn(`${worker.identifier} is now unreachable`);
                worker.reachable = false;
                await this.workerRepository.save(worker);

                const actionQueue = this.actionQueues[worker.identifier];
                // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
                if (!actionQueue) return;

                try {
                    // Retrieve jobs that were assigned to this dead worker
                    const waitingJobs = await actionQueue.getJobs([
                        'active',
                        'delayed',
                        'waiting',
                    ]);

                    await Promise.all(
                        waitingJobs.map(async (job) => {
                            try {
                                const action =
                                    await this.actionRepository.findOneOrFail({
                                        where: { uuid: job.data.uuid },
                                        relations: {
                                            template: true,
                                        },
                                    });

                                await job.remove();

                                // Re-schedule logic
                                const runtimeRequirements = {
                                    cpuCores: action.template?.cpuCores ?? 1,
                                    cpuMemory:
                                        action.template?.cpuMemory ?? 512,
                                    gpuMemory: action.template?.gpuMemory ?? -1,
                                    maxRuntime:
                                        action.maxRuntimeHours ??
                                        action.template?.maxRuntime ??
                                        4,
                                };

                                this.logger.log(
                                    `Re-queueing action ${action.uuid} from dead worker`,
                                );

                                //
                                await addActionQueue(
                                    action,
                                    runtimeRequirements,
                                    this.workerRepository,
                                    this.actionRepository,
                                    this.actionQueues,
                                    this.logger,
                                );
                            } catch (error) {
                                this.logger.error(
                                    // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
                                    `Failed to re-queue job ${job.id}`,
                                    error,
                                );
                            }
                        }),
                    );

                    // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
                    delete this.actionQueues[worker.identifier];
                    await actionQueue.close();
                } catch (error) {
                    this.logger.error(
                        `Error handling dead worker ${worker.identifier}`,
                        error,
                    );
                }
            }),
        );

        // Re-initialize queues for reachable workers (in case new ones appeared)
        const activeWorker = await this.workerRepository.find({
            where: { reachable: true },
        });

        for (const worker of activeWorker) {
            // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
            if (!this.actionQueues[worker.identifier]) {
                this.actionQueues[worker.identifier] = createQueue<ActionJobs>(
                    actionQueueName(worker.identifier),
                );
            }
        }

        this.onlineWorkers.set({}, activeWorker.length);
    }

    /**
     * Updates Prometheus metrics for Action Queues
     */
    @Cron(CronExpression.EVERY_SECOND)
    async checkQueueState(): Promise<void> {
        const queues = Object.values(this.actionQueues);

        const jobCounts = await Promise.all(
            queues.map((q) =>
                q.getJobCounts(
                    'waiting',
                    'delayed',
                    'active',
                    'completed',
                    'failed',
                ),
            ),
        );

        for (const [index, count] of jobCounts.entries()) {
            const queueName = queues[index]?.name;
            this.pendingJobs.set(
                { queue: queueName },
                count.waiting + count.delayed,
            );
            this.activeJobs.set({ queue: queueName }, count.active);
            this.completedJobs.set({ queue: queueName }, count.completed);
            this.failedJobs.set({ queue: queueName }, count.failed);
        }
    }

    // Helper to inspect queues (used by API)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async getAllJobs(): Promise<any[]> {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const jobs: any[] = [];

        for (const queue of Object.values(this.actionQueues)) {
            const _jobs = await queue.getJobs([
                'active',
                'delayed',
                'waiting',
                'completed',
                'failed',
            ]);
            jobs.push(..._jobs);
        }
        return jobs;
    }
}
