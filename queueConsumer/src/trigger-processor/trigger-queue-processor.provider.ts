import type { ActionCompletedConfig } from '@kleinkram/api-dto/types/actions/action-trigger.dto';
import {
    ActionEntity,
    ActionTemplateEntity,
    ActionTriggerEntity,
    FileEntity,
    FileEventEntity,
    MissionEntity,
    TemplateAccessService,
} from '@kleinkram/backend-common';
import { setKeepForever } from '@kleinkram/backend-common/entities/file/file-version.transitions';
import {
    ActionDispatchOverrides,
    ActionDispatcherService,
} from '@kleinkram/backend-common/modules/action-dispatcher/action-dispatcher.service';
import {
    QueueName,
    TriggerJob,
    TriggerJobs,
    TypedJob,
    unknownJob,
} from '@kleinkram/backend-common/queues/contracts';
import {
    TRIGGER_JOB_PAYLOADS,
    assertJobPayload,
} from '@kleinkram/backend-common/queues/payload-checks';
import {
    ActionState,
    ActionTriggerSource,
    FileEventType,
    TriggerEvent,
    TriggerType,
    isValidCron,
} from '@kleinkram/shared';
import { Processor } from '@nestjs/bullmq';
import { HttpException, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Job } from 'bullmq';
import { CronExpressionParser } from 'cron-parser';
import { minimatch } from 'minimatch';
import { Repository } from 'typeorm';
import { TraceJob } from '../tracing';
import { LoggedWorkerHost } from '../worker-host';

/**
 * Longest chain of actions that completion triggers start one after another.
 * Triggers can form a cycle, e.g. an action that retries itself on failure;
 * the cap ends it.
 */
export const MAX_PIPELINE_DEPTH = 10;

/**
 * Trigger jobs of any kind a queue consumer runs at the same time.
 */
const TRIGGER_QUEUE_CONCURRENCY = 3;

@Processor(QueueName.TRIGGERS, { concurrency: TRIGGER_QUEUE_CONCURRENCY })
@Injectable()
export class TriggerQueueProcessorProvider extends LoggedWorkerHost {
    private readonly logger = new Logger(TriggerQueueProcessorProvider.name);

    constructor(
        @InjectRepository(ActionTriggerEntity)
        private triggerRepository: Repository<ActionTriggerEntity>,
        @InjectRepository(FileEntity)
        private fileRepository: Repository<FileEntity>,
        @InjectRepository(FileEventEntity)
        private fileEventRepository: Repository<FileEventEntity>,
        @InjectRepository(ActionEntity)
        private actionRepository: Repository<ActionEntity>,
        private readonly actionDispatcher: ActionDispatcherService,
        private readonly templateAccessService: TemplateAccessService,
    ) {
        super();
    }

    @TraceJob()
    async process(job: TypedJob<TriggerJobs>): Promise<void> {
        assertJobPayload(job, TRIGGER_JOB_PAYLOADS);
        switch (job.name) {
            case TriggerJob.FILE_EVENT: {
                await this.handleFileEvent(job);
                return;
            }
            case TriggerJob.ACTION_COMPLETED: {
                await this.handleActionCompleted(job);
                return;
            }
            case TriggerJob.CRON_CHECK: {
                await this.handleCronCheck(job);
                return;
            }
            default: {
                throw unknownJob(job);
            }
        }
    }

    async handleFileEvent(
        job: Job<{ fileUuid: string; event: TriggerEvent }>,
    ): Promise<void> {
        const { fileUuid, event } = job.data;
        this.logger.debug(
            `Processing file event ${event} for file ${fileUuid}`,
        );

        const file = await this.fileRepository.findOne({
            where: { uuid: fileUuid },
            relations: {
                mission: {
                    project: true,
                },
            },
        });

        if (!file?.mission) {
            this.logger.warn(`File ${fileUuid} not found or has no mission`);
            return;
        }

        const triggers = await this.triggerRepository.find({
            where: [
                {
                    mission: { uuid: file.mission.uuid },
                    type: TriggerType.FILE,
                },
                {
                    mission: { uuid: file.mission.uuid },
                    type: TriggerType.CORRUPTED_FILE,
                },
                ...(file.mission.project
                    ? [
                          {
                              project: { uuid: file.mission.project.uuid },
                              type: TriggerType.FILE,
                          },
                          {
                              project: { uuid: file.mission.project.uuid },
                              type: TriggerType.CORRUPTED_FILE,
                          },
                      ]
                    : []),
            ],
            relations: {
                template: true,
                mission: true,
                project: true,
                creator: true,
            },
        });

        for (const trigger of triggers) {
            const config = trigger.config as {
                patterns?: string[];
                event?: TriggerEvent[];
            };

            if (trigger.type === TriggerType.CORRUPTED_FILE) {
                if (event !== TriggerEvent.CORRUPTED) {
                    continue;
                }
            } else {
                // TriggerType.FILE
                if (config.event && !config.event.includes(event)) {
                    continue;
                }
            }

            // Check pattern match if patterns defined
            const patterns = config.patterns ?? [];
            const matches = patterns.some((p) =>
                minimatch(file.filename, p, { dot: true, matchBase: true }),
            );

            if (patterns.length > 0 && !matches) {
                continue;
            }

            this.logger.log(
                `Trigger ${trigger.name} matched file ${file.filename}`,
            );
            await this.dispatchAction(
                trigger,
                file.mission,
                ActionTriggerSource.FILE_EVENT,
                file,
            );
        }
    }

    /** Whether the completion of `upstream` starts the trigger `trigger`. */
    private async startsAfter(
        trigger: ActionTriggerEntity,
        upstream: { state: ActionState; template: ActionTemplateEntity },
    ): Promise<boolean> {
        const config = trigger.config as Partial<ActionCompletedConfig>;
        const states: readonly ActionState[] | undefined = config.states;
        if (!states?.includes(upstream.state)) return false;
        if (config.upstreamTemplateUuid === undefined) return false;
        // Any version of the configured template counts, so a trigger keeps
        // working when the upstream template gets a new version.
        const configuredTemplate = await this.templateNameOf(
            config.upstreamTemplateUuid,
        );
        if (configuredTemplate !== upstream.template.name) return false;
        // The trigger runs as its creator, who must still see the template
        // whose actions start it.
        const creatorSeesUpstream = await this.templateAccessService.canUse(
            trigger.creator,
            upstream.template,
        );
        if (!creatorSeesUpstream) {
            this.logger.warn(
                `Trigger ${trigger.uuid} skipped: its creator can no longer see template ${upstream.template.name}`,
            );
        }
        return creatorSeesUpstream;
    }

    async handleActionCompleted(
        job: Job<{ actionUuid: string }>,
    ): Promise<void> {
        const upstream = await this.actionRepository.findOne({
            where: { uuid: job.data.actionUuid },
            relations: { template: true, mission: true },
        });
        if (!upstream?.mission || !upstream.template) return;
        if (
            upstream.state !== ActionState.DONE &&
            upstream.state !== ActionState.FAILED
        ) {
            return;
        }

        const triggers = await this.triggerRepository.find({
            where: {
                mission: { uuid: upstream.mission.uuid },
                type: TriggerType.ACTION_COMPLETED,
            },
            relations: { template: true, mission: true, creator: true },
        });
        if (triggers.length === 0) return;

        const matching: ActionTriggerEntity[] = [];
        for (const trigger of triggers) {
            const { state, template } = upstream;
            if (await this.startsAfter(trigger, { state, template })) {
                matching.push(trigger);
            }
        }
        if (matching.length === 0) return;

        if (upstream.pipelineDepth >= MAX_PIPELINE_DEPTH) {
            this.logger.warn(
                `Action ${upstream.uuid} ends a chain of ${MAX_PIPELINE_DEPTH.toString()} actions; its completion starts no further actions`,
            );
            return;
        }

        const fileUuid = await this.fileStillInMission(upstream);
        const retryable: unknown[] = [];
        for (const trigger of matching) {
            // A retried job starts only the follow-ups that failed before.
            const alreadyStarted = await this.actionRepository.exists({
                where: {
                    triggerUuid: trigger.uuid,
                    upstreamActionUuid: upstream.uuid,
                },
            });
            if (alreadyStarted) continue;

            this.logger.log(
                `Trigger ${trigger.name} matched completion of action ${upstream.uuid} (${upstream.state})`,
            );
            try {
                await this.startAction(
                    trigger,
                    upstream.mission,
                    ActionTriggerSource.ACTION_COMPLETED,
                    undefined,
                    {
                        upstreamActionUuid: upstream.uuid,
                        pipelineDepth: upstream.pipelineDepth + 1,
                        ...(fileUuid ? { fileUuid } : {}),
                    },
                );
            } catch (error) {
                this.logger.error(
                    `Failed to dispatch action for trigger ${trigger.uuid}: ${String(error)}`,
                );
                if (isRetryable(error)) retryable.push(error);
            }
        }

        // Failing the job hands it to the queue's retries; a rejection such as
        // lost access to the mission stays the same on every attempt.
        if (retryable.length > 0) {
            throw new AggregateError(
                retryable,
                `${retryable.length.toString()} follow-up action(s) of ${upstream.uuid} could not be started`,
            );
        }
    }

    /**
     * The upstream action's file, if it is still in the mission. The
     * follow-up's API key only reaches its own mission, so a file moved away
     * or deleted meanwhile is not handed on.
     */
    private async fileStillInMission(
        upstream: ActionEntity,
    ): Promise<string | undefined> {
        if (!upstream.fileUuid || !upstream.mission) return undefined;
        const inMission = await this.fileRepository.exists({
            where: {
                uuid: upstream.fileUuid,
                mission: { uuid: upstream.mission.uuid },
            },
        });
        if (inMission) return upstream.fileUuid;
        this.logger.warn(
            `File ${upstream.fileUuid} of action ${upstream.uuid} left its mission; follow-ups start without it`,
        );
        return undefined;
    }

    private async templateNameOf(uuid: string): Promise<string | undefined> {
        const template = await this.actionRepository.manager.findOne(
            ActionTemplateEntity,
            { where: { uuid }, select: { uuid: true, name: true } },
        );
        return template?.name;
    }

    async handleCronCheck(job: Job<{ timestamp: string }>): Promise<void> {
        const timestamp = new Date(job.data.timestamp);
        this.logger.debug(
            `Processing cron check for ${timestamp.toISOString()}`,
        );

        const triggers = await this.triggerRepository.find({
            where: { type: TriggerType.TIME },
            relations: {
                template: true,
                mission: true,
                creator: true,
            },
        });

        for (const trigger of triggers) {
            // project triggers have no mission, and neither has a trigger
            // whose mission was deleted before triggers were deleted with it
            if (!trigger.mission) continue;
            const config = trigger.config as { cron: string };
            if (!config.cron || !isValidCron(config.cron)) {
                continue;
            }

            try {
                const interval = CronExpressionParser.parse(config.cron, {
                    currentDate: timestamp,
                });
                const previous = interval.prev();

                // transform to date objects
                const previousDate: Date = previous.toDate();

                const now = timestamp.getTime();
                const oneMinuteAgo = now - 60_000;

                // We check if the previous scheduled date is after oneMinuteAgo.
                if (
                    previousDate.getTime() > oneMinuteAgo &&
                    previousDate.getTime() <= now
                ) {
                    this.logger.log(
                        `Trigger ${trigger.name} matched cron time ${previousDate.toISOString()}`,
                    );
                    await this.dispatchAction(
                        trigger,
                        trigger.mission,
                        ActionTriggerSource.CRON,
                    );
                }
            } catch (error) {
                this.logger.error(
                    `Error parsing cron for trigger ${trigger.uuid}: ${String(error)}`,
                );
            }
        }
    }

    private async dispatchAction(
        trigger: ActionTriggerEntity,
        targetMission: MissionEntity,
        triggerSource: ActionTriggerSource,
        file?: FileEntity,
        overrides: ActionDispatchOverrides = {},
    ): Promise<void> {
        try {
            await this.startAction(
                trigger,
                targetMission,
                triggerSource,
                file,
                overrides,
            );
        } catch (error) {
            this.logger.error(
                `Failed to dispatch action for trigger ${trigger.uuid}: ${String(error)}`,
            );
        }
    }

    private async startAction(
        trigger: ActionTriggerEntity,
        targetMission: MissionEntity,
        triggerSource: ActionTriggerSource,
        file?: FileEntity,
        overrides: ActionDispatchOverrides = {},
    ): Promise<void> {
        // project triggers run in the mission of the file
        const mission = trigger.mission ?? targetMission;
        const isRecovery =
            file !== undefined && trigger.type === TriggerType.CORRUPTED_FILE;

        // The recovery uploads its result as a new version. Raw recordings
        // are never deleted automatically, so the corrupted version is
        // kept forever, and the recovery does not start if that fails.
        if (isRecovery && file.activeVersion) {
            await setKeepForever(
                this.fileRepository.manager,
                file.activeVersion,
                true,
            );
        }

        const actionUuid = await this.actionDispatcher.dispatch(
            trigger.template.uuid,
            mission,
            trigger.creator,
            triggerSource,
            trigger.uuid,
            file ? { ...overrides, fileUuid: file.uuid } : overrides,
        );

        if (isRecovery) {
            await this.fileEventRepository.save(
                this.fileEventRepository.create({
                    type: FileEventType.RECOVERY_TRIGGERED,
                    file,
                    mission,
                    filenameSnapshot: file.filename,
                    details: {
                        triggeredBy: 'AUTOMATIC',
                        triggerUuid: trigger.uuid,
                        triggerName: trigger.name,
                        actionUuid,
                    },
                    action: { uuid: actionUuid } as ActionEntity,
                }),
            );
        }
    }
}

function isRetryable(error: unknown): boolean {
    return !(error instanceof HttpException) || error.getStatus() >= 500;
}
