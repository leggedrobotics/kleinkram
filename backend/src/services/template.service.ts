import { isAdmin } from '@/endpoints/auth/key-scope';
import { AuthHeader } from '@/endpoints/auth/parameter-decorator';
import { actionTemplateEntityToDto } from '@/serialization/action-template';
import {
    ActionTemplateDto,
    ActionTemplatesDto,
    ChangeTemplateOwnerDto,
    ChangeTemplateVisibilityDto,
    CreateTemplateDto,
    DeleteTemplateResponseDto,
    TemplateOwnerDto,
    TemplateOwnerOptionDto,
    TemplateOwnerOptionsDto,
    UpdateTemplateDto,
} from '@kleinkram/api-dto';
import {
    maintainedTemplatesSql,
    readableOwnerProjectSql,
    TEMPLATE_OWNER_GROUP_TYPES,
    TemplateAccessService,
    TemplateOwnerReference,
    usableTemplatesSql,
} from '@kleinkram/backend-common';
import { ActionTemplateEntity } from '@kleinkram/backend-common/entities/action/action-template.entity';
import { ActionTriggerEntity } from '@kleinkram/backend-common/entities/action/action-trigger.entity';
import { ActionEntity } from '@kleinkram/backend-common/entities/action/action.entity';
import { AccessGroupEntity } from '@kleinkram/backend-common/entities/auth/access-group.entity';
import { GroupMembershipEntity } from '@kleinkram/backend-common/entities/auth/group-membership.entity';
import { MissionEntity } from '@kleinkram/backend-common/entities/mission/mission.entity';
import { ProjectEntity } from '@kleinkram/backend-common/entities/project/project.entity';
import environment from '@kleinkram/backend-common/environment';
import {
    AccessGroupRights,
    AccessGroupType,
    TemplateOwnerKind,
    TemplateVisibility,
    TriggerType,
} from '@kleinkram/shared';
import {
    isImageInDockerNamespace,
    validateDockerImageName,
} from '@kleinkram/validation';
import {
    BadRequestException,
    ConflictException,
    ForbiddenException,
    Injectable,
    NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
    Brackets,
    EntityManager,
    In,
    ObjectLiteral,
    QueryFailedError,
    Repository,
    SelectQueryBuilder,
} from 'typeorm';
import { escapeLike } from './utilities';

/**
 * Correlated sub-query counting the triggers that run or wait for any version
 * of the template named like the outer `template` row. Triggers of deleted
 * missions are left out: they can never fire and nobody can see or delete
 * them.
 */
const countActiveTriggers = (
    subQuery: SelectQueryBuilder<ObjectLiteral>,
): SelectQueryBuilder<ObjectLiteral> =>
    subQuery
        .select('COUNT(trigger.uuid)', 'count')
        .from(ActionTriggerEntity, 'trigger')
        .innerJoin(
            MissionEntity,
            'mission',
            'mission.uuid = trigger.missionUuid AND mission.deletedAt IS NULL',
        )
        // EXISTS counts a trigger that waits for its own template once.
        .where(
            `EXISTS (SELECT 1 FROM "action_template" "t" WHERE "t"."name" = "template"."name" AND ("t"."uuid" = "trigger"."templateUuid" OR ("trigger"."type" = '${TriggerType.ACTION_COMPLETED}' AND "t"."uuid"::text = "trigger"."config"->>'upstreamTemplateUuid')))`,
        );

const parseCount = (value: unknown): number =>
    typeof value === 'string' || typeof value === 'number'
        ? Math.trunc(Number(value))
        : 0;

const primaryFirst = (type: AccessGroupType): number =>
    type === AccessGroupType.PRIMARY ? 0 : 1;

@Injectable()
export class TemplateService {
    private readonly DOCKER_NAMESPACE = environment.DOCKER_HUB_NAMESPACE;

    constructor(
        @InjectRepository(ActionTemplateEntity)
        private actionTemplateRepository: Repository<ActionTemplateEntity>,
        private templateAccessService: TemplateAccessService,
    ) {}

    async create(
        data: CreateTemplateDto,
        auth: AuthHeader,
    ): Promise<ActionTemplateDto> {
        this.validateDockerNamespace(data.dockerImage);

        const { ownerGroupUuid, ownerProjectUuid, visibility, ...fields } =
            data;
        const owner = await this.resolveNewOwner(
            { groupUuid: ownerGroupUuid, projectUuid: ownerProjectUuid },
            auth,
        );

        const template = this.actionTemplateRepository.create({
            ...fields,
            creator: { uuid: auth.user.uuid },
            ownerGroupUuid: owner.groupUuid ?? null,
            ownerProjectUuid: owner.projectUuid ?? null,
            visibility: visibility ?? TemplateVisibility.OWNER,

            // eslint-disable-next-line @typescript-eslint/naming-convention
            image_name: data.dockerImage,
            command: data.command ?? '',
            entrypoint: data.entrypoint ?? '',
            isArchived: false,
        });

        try {
            const saved = await this.actionTemplateRepository.save(template);
            return await this.findOneDto(saved.uuid, auth);
        } catch (error) {
            if (
                error instanceof QueryFailedError &&
                // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
                error.driverError?.code === '23505'
            ) {
                throw new ConflictException(
                    'Template with this name already exists',
                );
            }
            throw error;
        }
    }

    /**
     * Save a new version of the template identified by `uuid`.
     *
     * The template is resolved from the route, never from the body: the name
     * of the new version is always the stored name, so this endpoint cannot be
     * used to append to another template's history or to create a new one.
     * Only the template's maintainers may add versions; the new version keeps
     * the template's owner and visibility.
     */
    async createVersion(
        uuid: string,
        data: UpdateTemplateDto,
        auth: AuthHeader,
    ): Promise<ActionTemplateDto> {
        this.validateDockerNamespace(data.dockerImage);

        const { uuid: _ignored, ...fields } = data;

        try {
            const saved = await this.withMaintainedTemplate(
                uuid,
                auth,
                async (manager, base) => {
                    if (data.name !== base.name) {
                        throw new BadRequestException(
                            'A new version cannot change the template name.',
                        );
                    }
                    const latest = await manager.findOneOrFail(
                        ActionTemplateEntity,
                        {
                            where: { name: base.name },
                            order: { version: 'DESC' },
                        },
                    );
                    return manager.save(
                        manager.create(ActionTemplateEntity, {
                            ...fields,
                            name: base.name,
                            description: data.description,
                            // eslint-disable-next-line @typescript-eslint/naming-convention
                            image_name: data.dockerImage,
                            creator: { uuid: auth.user.uuid },
                            ownerGroupUuid: latest.ownerGroupUuid,
                            ownerProjectUuid: latest.ownerProjectUuid,
                            visibility: latest.visibility,
                            version: latest.version + 1,
                            command: data.command ?? '',
                            entrypoint: data.entrypoint ?? '',
                            isArchived: false,
                        }),
                    );
                },
            );
            return await this.findOneDto(saved.uuid, auth);
        } catch (error) {
            if (
                error instanceof QueryFailedError &&
                // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
                error.driverError?.code === '23505'
            ) {
                throw new ConflictException(
                    'Another version of this template was saved at the same time, please retry.',
                );
            }
            throw error;
        }
    }

    /**
     * Run `work` on the template `uuid` in a transaction that holds a lock on
     * its name, once `auth` is found to maintain it under that lock. Every
     * change to a template takes the lock, so `work` sees the owner and
     * visibility the caller was checked against, and a new version never
     * keeps sharing settings that were just replaced.
     */
    private async withMaintainedTemplate<T>(
        uuid: string,
        auth: AuthHeader,
        work: (
            manager: EntityManager,
            template: ActionTemplateEntity,
        ) => Promise<T>,
    ): Promise<T> {
        const { name } = await this.findModifiableTemplate(uuid, auth);
        return this.actionTemplateRepository.manager.transaction(
            async (manager) => {
                await manager.query(
                    `SELECT pg_advisory_xact_lock(hashtext('action_template:' || $1))`,
                    [name],
                );
                const template = await this.findModifiableTemplate(
                    uuid,
                    auth,
                    manager,
                );
                return work(manager, template);
            },
        );
    }

    /**
     * Load the template `uuid` and make sure `auth` maintains it.
     *
     * System templates cannot be changed by anyone through the API.
     */
    private async findModifiableTemplate(
        uuid: string,
        auth: AuthHeader,
        manager: EntityManager = this.actionTemplateRepository.manager,
    ): Promise<ActionTemplateEntity> {
        const template = await manager.findOne(ActionTemplateEntity, {
            where: { uuid },
        });

        if (!template) {
            throw new NotFoundException('Template not found');
        }

        await this.assertNotSystemTemplate(template.name);

        if (await this.templateAccessService.canMaintain(auth.user, template)) {
            return template;
        }

        // the template's existence is no secret to whoever may not see it
        if (!(await this.templateAccessService.canUse(auth.user, template))) {
            throw new NotFoundException('Template not found');
        }

        throw new ForbiddenException(
            'Only the maintainers of this template or an admin can modify it. Save your changes as a new template instead.',
        );
    }

    /**
     * Check that `auth` may give a template to `owner` and return it. Without
     * an owner the template goes to the caller's primary group.
     */
    private async resolveNewOwner(
        owner: TemplateOwnerReference,
        auth: AuthHeader,
    ): Promise<TemplateOwnerReference> {
        if (owner.groupUuid && owner.projectUuid) {
            throw new BadRequestException(
                'A template is owned by an access group or a project, not both.',
            );
        }

        if (owner.groupUuid) {
            const group = await this.actionTemplateRepository.manager.findOne(
                AccessGroupEntity,
                { where: { uuid: owner.groupUuid }, select: { type: true } },
            );
            if (!group) {
                throw new NotFoundException('Access group not found');
            }
            if (
                !(
                    TEMPLATE_OWNER_GROUP_TYPES as readonly AccessGroupType[]
                ).includes(group.type)
            ) {
                throw new BadRequestException(
                    'The public access group cannot own a template.',
                );
            }
        } else if (owner.projectUuid) {
            const exists = await this.actionTemplateRepository.manager.exists(
                ProjectEntity,
                { where: { uuid: owner.projectUuid } },
            );
            if (!exists) {
                throw new NotFoundException('Project not found');
            }
        } else {
            const primaryGroup =
                await this.templateAccessService.primaryGroupOf(auth.user.uuid);
            if (!primaryGroup) {
                throw new BadRequestException(
                    'You have no primary access group; choose an access group or a project as owner.',
                );
            }
            return { groupUuid: primaryGroup.uuid };
        }

        if (
            !(await this.templateAccessService.isMaintainerOf(auth.user, owner))
        ) {
            throw new ForbiddenException(
                owner.groupUuid
                    ? 'You can only give a template to an access group you are a member of.'
                    : 'You can only give a template to a project you have Write access to.',
            );
        }
        return owner;
    }

    /**
     * Give every version of the template `uuid` to another owner. The caller
     * must maintain it now and under the new owner.
     */
    async changeOwner(
        uuid: string,
        data: ChangeTemplateOwnerDto,
        auth: AuthHeader,
    ): Promise<ActionTemplateDto> {
        if (!data.ownerGroupUuid && !data.ownerProjectUuid) {
            throw new BadRequestException(
                'Name the new owner: ownerGroupUuid or ownerProjectUuid.',
            );
        }
        await this.withMaintainedTemplate(
            uuid,
            auth,
            async (manager, template) => {
                const owner = await this.resolveNewOwner(
                    {
                        groupUuid: data.ownerGroupUuid,
                        projectUuid: data.ownerProjectUuid,
                    },
                    auth,
                );
                await manager.update(
                    ActionTemplateEntity,
                    { name: template.name },
                    {
                        ownerGroupUuid: owner.groupUuid ?? null,
                        ownerProjectUuid: owner.projectUuid ?? null,
                    },
                );
            },
        );
        return this.findOneDto(uuid, auth);
    }

    /** Set who sees and runs every version of the template `uuid`. */
    async changeVisibility(
        uuid: string,
        data: ChangeTemplateVisibilityDto,
        auth: AuthHeader,
    ): Promise<ActionTemplateDto> {
        await this.withMaintainedTemplate(uuid, auth, (manager, template) =>
            manager.update(
                ActionTemplateEntity,
                { name: template.name },
                { visibility: data.visibility },
            ),
        );
        return this.findOneDto(uuid, auth);
    }

    /**
     * The owners `auth` may give a template: the groups they are a member of
     * (their primary group first) and the projects they have Write on.
     */
    async ownerOptions(auth: AuthHeader): Promise<TemplateOwnerOptionsDto> {
        const manager = this.actionTemplateRepository.manager;
        const memberships = await manager
            .createQueryBuilder(GroupMembershipEntity, 'membership')
            .innerJoinAndSelect('membership.accessGroup', 'accessGroup')
            .where('membership.userUuid = :userUuid', {
                userUuid: auth.user.uuid,
            })
            .andWhere('accessGroup.type IN (:...types)', {
                types: TEMPLATE_OWNER_GROUP_TYPES,
            })
            .andWhere(
                '(membership.expirationDate IS NULL OR membership.expirationDate > NOW())',
            )
            .getMany();

        const groups: TemplateOwnerOptionDto[] = memberships
            .flatMap((membership) =>
                membership.accessGroup ? [membership.accessGroup] : [],
            )
            // `toSorted` isn't available in this target; flatMap made a new array
            // eslint-disable-next-line unicorn/no-array-sort
            .sort(
                (a, b) =>
                    primaryFirst(a.type) - primaryFirst(b.type) ||
                    a.name.localeCompare(b.name),
            )
            .map((group) => ({
                kind: TemplateOwnerKind.GROUP,
                uuid: group.uuid,
                name:
                    group.type === AccessGroupType.PRIMARY
                        ? auth.user.name
                        : group.name,
                groupType: group.type,
            }));

        const projects = await manager
            .createQueryBuilder(ProjectEntity, 'project')
            .select(['project.uuid', 'project.name'])
            .where(
                `EXISTS (SELECT 1 FROM "project_access_view_entity" "access" WHERE "access"."projectuuid" = "project"."uuid" AND "access"."useruuid" = :userUuid AND "access"."rights" >= :rights)`,
                { userUuid: auth.user.uuid, rights: AccessGroupRights.WRITE },
            )
            .orderBy('project.name', 'ASC')
            .getMany();

        return {
            owners: [
                ...groups,
                ...projects.map((project) => ({
                    kind: TemplateOwnerKind.PROJECT,
                    uuid: project.uuid,
                    name: project.name,
                })),
            ],
        };
    }

    async findAll(
        skip: number,
        take: number,
        auth: AuthHeader,
        search?: string,
        includeArchived?: boolean,
    ): Promise<ActionTemplatesDto> {
        const qb = this.templateQuery(auth, 'name')
            .skip(skip)
            .take(take)
            .orderBy('template.name', 'ASC')
            .addOrderBy('template.version', 'DESC');

        if (!includeArchived) {
            qb.andWhere('template.isArchived = :archived', { archived: false });
        }

        if (search) {
            qb.andWhere(
                new Brackets((sub) => {
                    sub.where('template.name ILIKE :searchTerm', {
                        searchTerm: `%${escapeLike(search)}%`,
                    }).orWhere('template.image_name ILIKE :searchTerm', {
                        searchTerm: `%${escapeLike(search)}%`,
                    });
                }),
            );
        }

        const { entities, raw } =
            await qb.getRawAndEntities<Record<string, unknown>>();
        const count = await qb.getCount();

        return {
            count,
            data: await this.toDtos(entities, raw),
            skip,
            take,
        };
    }

    /**
     * Templates as `auth` sees them: only those they may use, with their
     * owner, whether `auth` maintains them, and how often they ran. Runs are
     * counted per template name or per version (`countBy`).
     */
    private templateQuery(
        auth: AuthHeader,
        countBy: 'name' | 'uuid',
    ): SelectQueryBuilder<ActionTemplateEntity> {
        const qb = this.actionTemplateRepository
            .createQueryBuilder('template')
            .leftJoinAndSelect('template.creator', 'creator')
            .leftJoinAndSelect('template.ownerGroup', 'ownerGroup')
            .leftJoinAndSelect('template.ownerProject', 'ownerProject')
            .setParameter('callerUuid', auth.user.uuid);

        if (isAdmin(auth.user)) {
            qb.addSelect('NOT "template"."isSystem"', 'canEdit');
            qb.addSelect('TRUE', 'ownerProjectReadable');
        } else {
            qb.andWhere(usableTemplatesSql('template', 'callerUuid'));
            qb.addSelect(
                maintainedTemplatesSql('template', 'callerUuid'),
                'canEdit',
            );
            qb.addSelect(
                readableOwnerProjectSql('template', 'callerUuid'),
                'ownerProjectReadable',
            );
        }

        qb.addSelect((subQuery) => {
            return subQuery
                .select('COUNT(action.uuid)', 'count')
                .from(ActionEntity, 'action')
                .leftJoin('action.template', 't')
                .where(
                    countBy === 'name'
                        ? 't.name = template.name'
                        : 't.uuid = template.uuid',
                );
        }, 'executionCount');
        qb.addSelect(countActiveTriggers, 'triggerCount');
        return qb;
    }

    private async toDtos(
        entities: ActionTemplateEntity[],
        raw: Record<string, unknown>[],
    ): Promise<ActionTemplateDto[]> {
        const personNames = await this.namesOfPrimaryGroups(entities);
        return entities.map((entity) => {
            const rawRow = raw.find((r) => r.template_uuid === entity.uuid);
            return actionTemplateEntityToDto(entity, {
                executionCount: parseCount(rawRow?.executionCount),
                triggerCount: parseCount(rawRow?.triggerCount),
                canEdit: rawRow?.canEdit === true,
                owner: this.ownerOf(
                    entity,
                    personNames,
                    rawRow?.ownerProjectReadable === true,
                ),
            });
        });
    }

    /**
     * The owner of `entity`. A template visible to everyone can be owned by a
     * project the caller cannot read; its name and UUID stay hidden then.
     */
    private ownerOf(
        entity: ActionTemplateEntity,
        personNames: Map<string, string>,
        ownerProjectReadable: boolean,
    ): TemplateOwnerDto | null {
        if (entity.ownerGroup) {
            return {
                kind: TemplateOwnerKind.GROUP,
                uuid: entity.ownerGroup.uuid,
                name:
                    personNames.get(entity.ownerGroup.uuid) ??
                    entity.ownerGroup.name,
                groupType: entity.ownerGroup.type,
            };
        }
        if (entity.ownerProject) {
            return ownerProjectReadable
                ? {
                      kind: TemplateOwnerKind.PROJECT,
                      uuid: entity.ownerProject.uuid,
                      name: entity.ownerProject.name,
                  }
                : { kind: TemplateOwnerKind.PROJECT, uuid: null, name: null };
        }
        return null;
    }

    /**
     * A primary group's name is only made unique from its user's name, so a
     * personal template shows the name of the person instead.
     */
    private async namesOfPrimaryGroups(
        entities: ActionTemplateEntity[],
    ): Promise<Map<string, string>> {
        const groupUuids = [
            ...new Set(
                entities.flatMap((entity) =>
                    entity.ownerGroup?.type === AccessGroupType.PRIMARY
                        ? [entity.ownerGroup.uuid]
                        : [],
                ),
            ),
        ];
        if (groupUuids.length === 0) return new Map();
        const memberships = await this.actionTemplateRepository.manager.find(
            GroupMembershipEntity,
            {
                where: { accessGroup: { uuid: In(groupUuids) } },
                relations: { accessGroup: true, user: true },
            },
        );
        return new Map(
            memberships.flatMap((membership) =>
                membership.accessGroup && membership.user
                    ? [[membership.accessGroup.uuid, membership.user.name]]
                    : [],
            ),
        );
    }

    /** One template version as `auth` sees it; 404 if they may not see it. */
    private async findOneDto(
        uuid: string,
        auth: AuthHeader,
    ): Promise<ActionTemplateDto> {
        const { entities, raw } = await this.templateQuery(auth, 'uuid')
            .andWhere('template.uuid = :uuid', { uuid })
            .getRawAndEntities<Record<string, unknown>>();
        const dtos = await this.toDtos(entities, raw);
        const dto = dtos.at(0);
        if (!dto) {
            throw new NotFoundException('Template not found');
        }
        return dto;
    }

    /**
     * Refuse to change or remove a template the platform owns.
     *
     * `script-runner` is shared by every `run-script` execution across the
     * deployment, so one person editing or deleting it would break the feature
     * for everyone. It is seeded by migration and changed the same way.
     */
    private async assertNotSystemTemplate(name: string): Promise<void> {
        const system = await this.actionTemplateRepository.findOne({
            where: { name, isSystem: true },
            select: { uuid: true },
        });

        if (system) {
            throw new ForbiddenException(
                `"${name}" is managed by Kleinkram and cannot be modified or deleted.`,
            );
        }
    }

    /**
     * Delete or archive a template based on its usage.
     *
     * This will target all versions of the template with the same name.
     *
     * @param uuid
     */
    async delete(
        uuid: string,
        auth: AuthHeader,
    ): Promise<DeleteTemplateResponseDto> {
        return this.withMaintainedTemplate(
            uuid,
            auth,
            async (manager, { name }) => {
                // Lock every version first. Saving a trigger takes a key
                // share lock on the template it references (foreign key),
                // so a trigger created or changed meanwhile waits for this
                // transaction, and one saved before is seen by the counts.
                const versions = await manager.find(ActionTemplateEntity, {
                    where: { name },
                    select: { uuid: true },
                    lock: { mode: 'pessimistic_write' },
                });
                const versionUuids = versions.map((version) => version.uuid);

                // A trigger is automation someone set up on a mission.
                // Deleting or archiving the template it runs or waits for
                // would silently break it, so the trigger has to be deleted
                // or changed first.
                const activeTriggerCount = await manager
                    .createQueryBuilder(ActionTriggerEntity, 'trigger')
                    .innerJoin('trigger.mission', 'mission')
                    .where(
                        new Brackets((runsOrFollows) => {
                            runsOrFollows
                                .where(
                                    'trigger.templateUuid IN (:...versionUuids)',
                                )
                                .orWhere(
                                    "trigger.type = :actionCompleted AND trigger.config->>'upstreamTemplateUuid' IN (:...versionUuids)",
                                );
                        }),
                    )
                    .setParameters({
                        versionUuids,
                        actionCompleted: TriggerType.ACTION_COMPLETED,
                    })
                    .getCount();
                if (activeTriggerCount > 0) {
                    throw new ConflictException(
                        activeTriggerCount === 1
                            ? 'Used by 1 trigger. Delete or change it first.'
                            : `Used by ${activeTriggerCount.toString()} triggers. Delete or change them first.`,
                    );
                }

                // Any trigger left belongs to a deleted mission (or was
                // deleted with it) and can never fire again: it goes with
                // the template, so it doesn't keep the template around.
                await manager
                    .createQueryBuilder()
                    .delete()
                    .from(ActionTriggerEntity)
                    .where({ templateUuid: In(versionUuids) })
                    .execute();

                const totalExecutionCount = await manager
                    .createQueryBuilder(ActionEntity, 'action')
                    .innerJoin('action.template', 'template')
                    .where('template.uuid IN (:...versionUuids)', {
                        versionUuids,
                    })
                    .getCount();

                // executions keep their template: archive it instead
                if (totalExecutionCount > 0) {
                    await manager.update(
                        ActionTemplateEntity,
                        { name },
                        { isArchived: true },
                    );
                    return { archived: true, deleted: false };
                }
                await manager.delete(ActionTemplateEntity, { name });
                return { archived: false, deleted: true };
            },
        );
    }

    async findRevisions(
        uuid: string,
        skip: number,
        take: number,
        auth: AuthHeader,
    ): Promise<ActionTemplatesDto> {
        const current = await this.actionTemplateRepository.findOne({
            where: { uuid },
            select: {
                name: true,
            },
        });

        if (!current) {
            throw new NotFoundException('Template not found');
        }

        // all versions share their visibility, so an empty page means the
        // caller may not see the template at all
        const qb = this.templateQuery(auth, 'uuid')
            .andWhere('template.name = :name', { name: current.name })
            .orderBy('template.version', 'DESC')
            .skip(skip)
            .take(take);

        const { entities, raw } =
            await qb.getRawAndEntities<Record<string, unknown>>();
        const count = await qb.getCount();
        if (count === 0) {
            throw new NotFoundException('Template not found');
        }

        return {
            count,
            data: await this.toDtos(entities, raw),
            skip,
            take,
        };
    }

    async isNameAvailable(name: string): Promise<boolean> {
        const count = await this.actionTemplateRepository.count({
            where: { name },
        });
        return count === 0;
    }

    private validateDockerNamespace(imageName: string): void {
        if (!isImageInDockerNamespace(imageName, this.DOCKER_NAMESPACE)) {
            throw new ConflictException(
                `Only images from the ${this.DOCKER_NAMESPACE} namespace are allowed`,
            );
        }
        validateDockerImageName(imageName);
    }
}
