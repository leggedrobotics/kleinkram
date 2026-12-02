import {
    ActionEntity,
    ActionTriggerEntity,
    FileEntity,
    FileEventEntity,
    MissionEntity,
} from '@kleinkram/backend-common';
import { setKeepForever } from '@kleinkram/backend-common/entities/file/file-version.transitions';
import { ActionDispatcherService } from '@kleinkram/backend-common/modules/action-dispatcher/action-dispatcher.service';
import {
    ActionTriggerSource,
    FileEventType,
    TriggerEvent,
    TriggerType,
    isValidCron,
} from '@kleinkram/shared';
import { Process, Processor } from '@nestjs/bull';
import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Job } from 'bull';
import { CronExpressionParser } from 'cron-parser';
import { minimatch } from 'minimatch';
import { Repository } from 'typeorm';

@Processor('trigger-queue')
@Injectable()
export class TriggerQueueProcessorProvider {
    private readonly logger = new Logger(TriggerQueueProcessorProvider.name);

    constructor(
        @InjectRepository(ActionTriggerEntity)
        private triggerRepository: Repository<ActionTriggerEntity>,
        @InjectRepository(FileEntity)
        private fileRepository: Repository<FileEntity>,
        @InjectRepository(FileEventEntity)
        private fileEventRepository: Repository<FileEventEntity>,
        private readonly actionDispatcher: ActionDispatcherService,
    ) {}

    @Process('fileEvent')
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

    @Process('cronCheck')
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

    /**
     * The recovery uploads its result as a new version. Raw recordings are
     * never deleted automatically, so the corrupted version is kept forever.
     */
    private async keepCorruptedVersion(file: FileEntity): Promise<void> {
        if (!file.activeVersion) return;
        try {
            await setKeepForever(
                this.fileRepository.manager,
                file.activeVersion,
                true,
            );
        } catch (error) {
            this.logger.warn(
                `Could not keep version ${file.activeVersion.uuid} of file ${file.uuid}: ${String(error)}`,
            );
        }
    }

    private async dispatchAction(
        trigger: ActionTriggerEntity,
        targetMission: MissionEntity,
        triggerSource: ActionTriggerSource,
        file?: FileEntity,
    ): Promise<void> {
        try {
            // project triggers run in the mission of the file
            const mission = trigger.mission ?? targetMission;
            const actionUuid = await this.actionDispatcher.dispatch(
                trigger.template.uuid,
                mission,
                trigger.creator,
                triggerSource,
                trigger.uuid,
                file ? { fileUuid: file.uuid } : {},
            );

            if (file && trigger.type === TriggerType.CORRUPTED_FILE) {
                await this.keepCorruptedVersion(file);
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
        } catch (error) {
            this.logger.error(
                `Failed to dispatch action for trigger ${trigger.uuid}: ${String(error)}`,
            );
        }
    }
}
