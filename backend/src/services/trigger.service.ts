import { addAccessConstraintsToTriggerQuery } from '@/endpoints/auth/auth-helper';
import { isAdmin } from '@/endpoints/auth/key-scope';
import { MissionGuardService } from '@/endpoints/auth/mission-guard.service';
import {
    ActionTriggerDto,
    CreateActionTriggerDto,
    UpdateActionTriggerDto,
} from '@kleinkram/api-dto';
import {
    ACTION_COMPLETED_STATES,
    TriggerConfig,
} from '@kleinkram/api-dto/types/actions/action-trigger.dto';
import {
    ActionTemplateEntity,
    ActionTriggerEntity,
    ApiKeyEntity,
    MissionEntity,
    TemplateAccessService,
    UserEntity,
} from '@kleinkram/backend-common';
import { ActionDispatcherService } from '@kleinkram/backend-common/modules/action-dispatcher/action-dispatcher.service';
import {
    createQueue,
    enqueue,
    QueueName,
    TriggerJob,
    TriggerJobs,
    TypedQueue,
} from '@kleinkram/backend-common/queues/contracts';
import { cronCheckJobOptions } from '@kleinkram/backend-common/queues/job-options';
import {
    AccessGroupRights,
    ActionTriggerSource,
    isValidCron,
    TriggerEvent,
    TriggerType,
} from '@kleinkram/shared';
import { getNameValidationError } from '@kleinkram/validation';
import {
    BadRequestException,
    ConflictException,
    ForbiddenException,
    Injectable,
    NotFoundException,
    OnModuleDestroy,
    OnModuleInit,
    PayloadTooLargeException,
} from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import type { JobsOptions } from 'bullmq';
import { isUUID } from 'class-validator';
import { EntityManager, Not, Repository } from 'typeorm';

const MAX_WEBHOOK_PAYLOAD_SIZE = 100 * 1024; // 100KB

@Injectable()
export class TriggerService implements OnModuleInit, OnModuleDestroy {
    private triggerQueue!: TypedQueue<TriggerJobs>;

    constructor(
        @InjectRepository(ActionTriggerEntity)
        private triggerRepository: Repository<ActionTriggerEntity>,
        @InjectRepository(ActionTemplateEntity)
        private templateRepository: Repository<ActionTemplateEntity>,
        private readonly actionDispatcher: ActionDispatcherService,
        private readonly missionGuardService: MissionGuardService,
        private readonly templateAccessService: TemplateAccessService,
    ) {}

    onModuleInit(): void {
        this.triggerQueue = createQueue<TriggerJobs>(QueueName.TRIGGERS);
    }

    async onModuleDestroy(): Promise<void> {
        await this.triggerQueue.close();
    }

    async findAll(
        user: UserEntity,
        missionUuid?: string,
        apiKey?: ApiKeyEntity,
        page: { skip?: number | undefined; take?: number | undefined } = {},
    ): Promise<{ triggers: ActionTriggerDto[]; count: number }> {
        if (missionUuid && !isAdmin(user)) {
            const hasAccess = apiKey
                ? this.missionGuardService.canKeyAccessMission(
                      apiKey,
                      missionUuid,
                      AccessGroupRights.READ,
                  )
                : await this.missionGuardService.canAccessMission(
                      user,
                      missionUuid,
                      AccessGroupRights.READ,
                  );
            if (!hasAccess) {
                throw new ForbiddenException('Forbidden resource');
            }
        }

        const query = this.triggerRepository
            .createQueryBuilder('trigger')
            .leftJoinAndSelect('trigger.template', 'template')
            .leftJoinAndSelect('trigger.creator', 'creator')
            // inner join: triggers of deleted missions are hidden with them
            .innerJoinAndSelect('trigger.mission', 'mission')
            .leftJoinAndSelect('mission.project', 'project');

        if (missionUuid) {
            query.andWhere('trigger.missionUuid = :missionUuid', {
                missionUuid,
            });
        }

        // API keys are scoped to their mission (verified above); skip user-level
        // access constraints for them. Session users get SQL-level filtering.
        if (!isAdmin(user) && !apiKey) {
            addAccessConstraintsToTriggerQuery(query, user.uuid);
        }

        // the uuid keeps the order stable between pages for triggers created
        // in the same instant
        query
            .orderBy('trigger.createdAt', 'DESC')
            .addOrderBy('trigger.uuid', 'ASC');
        if (page.skip !== undefined) query.skip(page.skip);
        if (page.take !== undefined) query.take(page.take);

        const [entities, count] = await query.getManyAndCount();
        return {
            triggers: entities.map((entity) => this.toDto(entity)),
            count,
        };
    }

    async findOne(uuid: string): Promise<ActionTriggerDto> {
        const trigger = await this.triggerRepository.findOne({
            where: { uuid },
            relations: {
                template: true,
                creator: true,
                mission: { project: true },
            },
        });

        if (!trigger) {
            throw new NotFoundException('Trigger not found');
        }

        return this.toDto(trigger);
    }

    async create(
        dto: CreateActionTriggerDto,
        creator: UserEntity,
    ): Promise<ActionTriggerDto> {
        const template = await this.templateRepository.findOneBy({
            uuid: dto.templateUuid,
        });
        // a trigger launches as its creator, who must be able to run it
        if (
            !template ||
            !(await this.templateAccessService.canUse(creator, template))
        ) {
            throw new NotFoundException('Template not found');
        }

        return this.triggerRepository.manager.transaction(async (manager) => {
            const mission = await this.lockMission(manager, dto.missionUuid);
            await this.assertNameIsFree(manager, dto.name, mission.uuid);
            const config = await this.validateConfig(
                manager,
                dto.type,
                dto.config as Record<string, unknown>,
                creator,
            );

            const saved = await manager.save(
                manager.create(ActionTriggerEntity, {
                    name: dto.name,
                    description: dto.description,
                    type: dto.type,
                    config,
                    template,
                    mission,
                    creator,
                }),
            );
            return this.toDto(saved);
        });
    }

    async update(
        uuid: string,
        dto: UpdateActionTriggerDto,
        caller: UserEntity,
    ): Promise<ActionTriggerDto> {
        // The mission the trigger ends up in is locked before the trigger, the
        // same order as when a mission is deleted with its triggers.
        const current = await this.triggerRepository.findOneBy({ uuid });
        // project triggers are managed through the project settings
        if (!current?.missionUuid) {
            throw new NotFoundException('Trigger not found');
        }
        const currentMissionUuid = current.missionUuid;

        return this.triggerRepository.manager.transaction(async (manager) => {
            const missionUuid = dto.missionUuid ?? currentMissionUuid;
            const mission = await this.lockMission(manager, missionUuid);
            const trigger = await this.lockTrigger(manager, uuid);

            const isMoved = missionUuid !== trigger.missionUuid;
            if (isMoved && !dto.missionUuid) {
                throw new ConflictException(
                    'The trigger was moved in the meantime, please try again',
                );
            }

            if (dto.type || dto.config) {
                trigger.config = await this.validateConfig(
                    manager,
                    dto.type ?? trigger.type,
                    (dto.config ?? trigger.config) as Record<string, unknown>,
                    caller,
                );
            }

            // Whoever changes what the trigger runs, or when, must be able to
            // run its template, as when creating it.
            if (
                dto.templateUuid !== undefined ||
                dto.type !== undefined ||
                dto.config !== undefined ||
                isMoved
            ) {
                trigger.template = await this.usableTemplate(
                    manager,
                    dto.templateUuid,
                    trigger.template,
                    caller,
                );
            }

            // Partial update of matching fields. A changed name follows the
            // naming rules; an unchanged one is kept even if it predates them.
            const name = dto.name ?? trigger.name;
            const isRenamed = name !== trigger.name;
            if (isRenamed) {
                const error = getNameValidationError(name, 'Trigger name');
                if (error !== undefined) throw new BadRequestException(error);
            }
            // Triggers from before names had to be unique in their mission
            // can still be edited: only a new name or mission is checked.
            if (isRenamed || isMoved) {
                await this.assertNameIsFree(manager, name, missionUuid, uuid);
            }

            trigger.name = name;
            trigger.mission = mission;
            if (dto.description !== undefined)
                trigger.description = dto.description;
            if (dto.type !== undefined) trigger.type = dto.type;

            return this.toDto(await manager.save(trigger));
        });
    }

    /** The template `templateUuid`, or else `current`, if `caller` may use it. */
    private async usableTemplate(
        manager: EntityManager,
        templateUuid: string | undefined,
        current: ActionTemplateEntity,
        caller: UserEntity,
    ): Promise<ActionTemplateEntity> {
        const template = templateUuid
            ? await manager.findOneBy(ActionTemplateEntity, {
                  uuid: templateUuid,
              })
            : current;
        if (
            !template ||
            !(await this.templateAccessService.canUse(caller, template))
        ) {
            throw new NotFoundException('Template not found');
        }
        return template;
    }

    async delete(uuid: string): Promise<void> {
        const result = await this.triggerRepository.delete({ uuid });
        if (result.affected === 0) {
            throw new NotFoundException('Trigger not found');
        }
    }

    /**
     * Locks the mission, so two requests can't give the same name to two of
     * its triggers at the same time.
     */
    private async lockMission(
        manager: EntityManager,
        uuid: string,
    ): Promise<MissionEntity> {
        // locked without its project: Postgres can't lock outer joins
        const locked = await manager.findOne(MissionEntity, {
            where: { uuid },
            select: { uuid: true },
            lock: { mode: 'pessimistic_write' },
        });
        if (!locked) {
            throw new NotFoundException('Mission not found');
        }
        return manager.findOneOrFail(MissionEntity, {
            where: { uuid },
            relations: { project: true },
        });
    }

    /** Locks the trigger and loads its state as of now. */
    private async lockTrigger(
        manager: EntityManager,
        uuid: string,
    ): Promise<ActionTriggerEntity> {
        // locked without its relations: Postgres can't lock outer joins
        await manager.findOne(ActionTriggerEntity, {
            where: { uuid },
            select: { uuid: true },
            lock: { mode: 'pessimistic_write' },
        });
        const trigger = await manager.findOne(ActionTriggerEntity, {
            where: { uuid },
            relations: {
                template: true,
                mission: { project: true },
                creator: true,
            },
        });
        if (!trigger) {
            throw new NotFoundException('Trigger not found');
        }
        return trigger;
    }

    private async assertNameIsFree(
        manager: EntityManager,
        name: string,
        missionUuid: string,
        ownUuid?: string,
    ): Promise<void> {
        const isTaken = await manager.exists(ActionTriggerEntity, {
            where: {
                name,
                missionUuid,
                ...(ownUuid === undefined ? {} : { uuid: Not(ownUuid) }),
            },
        });
        if (isTaken) {
            throw new ConflictException(
                `A trigger named "${name}" already exists in this mission`,
            );
        }
    }

    private toDto(entity: ActionTriggerEntity): ActionTriggerDto {
        return {
            uuid: entity.uuid,
            name: entity.name,
            description: entity.description,
            templateUuid: entity.templateUuid,
            templateName: entity.template.name,
            missionUuid: entity.missionUuid,
            projectUuid: entity.mission?.project?.uuid ?? null,
            type: entity.type,
            config: entity.config,
            creatorUuid: entity.creatorUuid,
            creatorName: entity.creator.name,
            createdAt: entity.createdAt,
            updatedAt: entity.updatedAt,
        };
    }

    async triggerWebhook(
        uuid: string,
        payload: Record<string, unknown>,
    ): Promise<{
        actionUuid: string;
        templateUuid: string;
        createdAt: Date;
    }> {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment
        const p = payload as any;
        if (typeof p !== 'object' || p === null || Array.isArray(p)) {
            throw new BadRequestException('Payload must be a plain object');
        }

        const payloadSize = Buffer.byteLength(JSON.stringify(payload));
        if (payloadSize > MAX_WEBHOOK_PAYLOAD_SIZE) {
            throw new PayloadTooLargeException(
                `Payload size ${payloadSize.toString()} exceeds limit of ${MAX_WEBHOOK_PAYLOAD_SIZE.toString()} bytes`,
            );
        }

        const trigger = await this.triggerRepository.findOne({
            where: { uuid },
            relations: {
                template: true,
                mission: true,
                creator: true,
            },
        });

        // a trigger whose mission was deleted can't run any more (newer
        // deletions remove the trigger with the mission)
        if (!trigger?.mission) {
            throw new NotFoundException('Trigger not found');
        }

        if (trigger.type !== TriggerType.WEBHOOK) {
            throw new BadRequestException('Trigger is not a webhook trigger');
        }

        const actionUuid = await this.actionDispatcher.dispatch(
            trigger.template.uuid,
            trigger.mission,
            trigger.creator,
            ActionTriggerSource.WEBHOOK,
            trigger.uuid,
        );

        return {
            actionUuid,
            templateUuid: trigger.template.uuid,
            createdAt: new Date(),
        };
    }

    /** @returns the config to store */
    private async validateConfig(
        manager: EntityManager,
        type: TriggerType,
        config: Record<string, unknown>,
        caller: UserEntity,
    ): Promise<TriggerConfig> {
        if (type === TriggerType.TIME) {
            const cron = config.cron;
            if (typeof cron !== 'string' || !isValidCron(cron)) {
                throw new BadRequestException('Invalid cron expression');
            }
            return config as TriggerConfig;
        }

        if (type === TriggerType.ACTION_COMPLETED) {
            return this.validateActionCompletedConfig(manager, config, caller);
        }

        if (type === TriggerType.FILE) {
            const patterns = config.patterns;
            if (!Array.isArray(patterns) || patterns.length === 0) {
                throw new BadRequestException(
                    'Invalid file trigger configuration: "patterns" must be a non-empty array',
                );
            }
            const hasInvalidPattern = patterns.some(
                (pattern) =>
                    typeof pattern !== 'string' || pattern.trim().length === 0,
            );
            if (hasInvalidPattern) {
                throw new BadRequestException(
                    'Invalid file trigger configuration: all "patterns" entries must be non-empty strings',
                );
            }
        }
        return config as TriggerConfig;
    }

    private async validateActionCompletedConfig(
        manager: EntityManager,
        config: Record<string, unknown>,
        caller: UserEntity,
    ): Promise<TriggerConfig> {
        const { upstreamTemplateUuid, states } = config;
        if (
            typeof upstreamTemplateUuid !== 'string' ||
            !isUUID(upstreamTemplateUuid)
        ) {
            throw new BadRequestException(
                'Invalid action completed trigger configuration: "upstreamTemplateUuid" must be a UUID',
            );
        }
        const allowed: readonly unknown[] = ACTION_COMPLETED_STATES;
        if (
            !Array.isArray(states) ||
            states.length === 0 ||
            states.some((state) => !allowed.includes(state))
        ) {
            throw new BadRequestException(
                `Invalid action completed trigger configuration: "states" must be a non-empty array of ${ACTION_COMPLETED_STATES.join(', ')}`,
            );
        }
        // The share lock makes a deletion of the template wait for this
        // trigger, so the deletion sees it and refuses.
        const upstreamTemplate = await manager.findOne(ActionTemplateEntity, {
            where: {
                uuid: upstreamTemplateUuid.toLowerCase(),
                isArchived: false,
            },
            select: {
                uuid: true,
                isSystem: true,
                visibility: true,
                ownerGroupUuid: true,
                ownerProjectUuid: true,
            },
            lock: { mode: 'pessimistic_read' },
        });
        if (
            !upstreamTemplate ||
            !(await this.templateAccessService.canUse(caller, upstreamTemplate))
        ) {
            throw new NotFoundException('Upstream template not found');
        }
        return {
            upstreamTemplateUuid: upstreamTemplateUuid.toLowerCase(),
            states: ACTION_COMPLETED_STATES.filter((state) =>
                states.includes(state),
            ),
        };
    }

    async addFileEvent(
        fileUuid: string,
        event: TriggerEvent,
        options?: JobsOptions,
    ): Promise<void> {
        await enqueue(
            this.triggerQueue,
            TriggerJob.FILE_EVENT,
            { fileUuid, event },
            options,
        );
    }

    /**
     *
     * Adds a cron check job to the queue.
     *
     * We use a deterministic job ID based on the current minute to ensure that
     * if multiple backend instances are running, they don't produce duplicate jobs.
     * A job whose ID is taken is not added again.
     *
     */
    @Cron(CronExpression.EVERY_MINUTE)
    async addCronCheck(): Promise<void> {
        const timestamp = new Date();

        await enqueue(
            this.triggerQueue,
            TriggerJob.CRON_CHECK,
            { timestamp: timestamp.toISOString() },
            { ...cronCheckJobOptions(timestamp), attempts: 3 },
        );
    }
}
