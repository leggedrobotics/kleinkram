import { addAccessConstraintsToProjectQuery } from '@/endpoints/auth/auth-helper';
import { isAdmin } from '@/endpoints/auth/key-scope';
import {
    CreateProject,
    DefaultRightDto,
    DefaultRights,
    ProjectDto,
    ProjectsDto,
    ProjectStarDto,
    ProjectWithRequiredMetadataTypesDto,
    RecentProjectDto,
    SortOrder,
    UpdateProject,
} from '@kleinkram/api-dto';
import { getNameValidationError } from '@kleinkram/validation';
import {
    BadRequestException,
    ConflictException,
    Injectable,
    NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
    DataSource,
    EntityManager,
    ILike,
    In,
    Not,
    Repository,
    SelectQueryBuilder,
} from 'typeorm';
import { ownerGrant } from './owner-grant';
import { changedFields, ProjectAuditService } from './project-audit.service';
import {
    assertGrantableAccessRights,
    assertValidPublicAccessRights,
    isPublicAccessGroup,
} from './public-access';
import { findRecentProjects } from './recent-projects';
import { UserService } from './user.service';

import {
    addProjectCreatorFilter,
    addProjectFilters,
    addSort,
    sortLikeIds,
} from './utilities';

import { AuthHeader } from '@/endpoints/auth/parameter-decorator';
import {
    projectEntityToDto,
    projectEntityToDtoWithMissionCountAndMetadataTypes,
    projectEntityToDtoWithRequiredMetadataTypes,
} from '@/serialization';
import {
    AccessGroupEntity,
    ActionTemplateEntity,
    ActionTriggerEntity,
    CategoryEntity,
    MetadataTypeEntity,
    MissionEntity,
    ProjectAccessEntity,
    ProjectAccessViewEntity,
    ProjectEntity,
    ProjectStarEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import {
    AccessGroupConfig,
    AccessGroupRights,
    AccessGroupType,
    ProjectEventType,
    PUBLIC_ACCESS_GROUP,
    RECOVER_MCAP_TEMPLATE_UUID,
    RECOVER_MCAP_TRIGGER_NAME,
    TriggerType,
} from '@kleinkram/shared';
import { ConfigService } from '@nestjs/config';

/**
 * Alias of the computed column holding the number of missions of a project, see
 * {@link ProjectService._addMissionCountForSorting}. The ORDER BY refers to the
 * column by this alias, which is what makes TypeORM carry the sort over into
 * the distinct-ids query it runs for paginated queries with joins.
 */
const PROJECT_MISSION_COUNT_SORT_ALIAS = 'project_mission_count';

const FIND_MANY_SORT_KEYS = {
    projectName: 'project.name',
    description: 'project.description',
    name: 'project.name',
    createdAt: 'project.createdAt',
    updatedAt: 'project.updatedAt',
    creator: 'creator.name',
    rights: 'projectAccessView.rights',
    nrOfMissions: PROJECT_MISSION_COUNT_SORT_ALIAS,
};

@Injectable()
export class ProjectService {
    private config: AccessGroupConfig;

    constructor(
        @InjectRepository(ProjectEntity)
        private projectRepository: Repository<ProjectEntity>,
        private userService: UserService,
        @InjectRepository(ProjectAccessEntity)
        private projectAccessRepository: Repository<ProjectAccessEntity>,
        @InjectRepository(MetadataTypeEntity)
        private metadataTypeRepository: Repository<MetadataTypeEntity>,
        @InjectRepository(AccessGroupEntity)
        private accessGroupRepository: Repository<AccessGroupEntity>,
        @InjectRepository(ProjectStarEntity)
        private projectStarRepository: Repository<ProjectStarEntity>,
        private configService: ConfigService,
        private readonly dataSource: DataSource,
        private readonly projectAudit: ProjectAuditService,
    ) {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        const config = this.configService.get('accessConfig');
        if (config === undefined) throw new Error('Access config not found');
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        this.config = config;
    }

    private async _getProjectSizes(
        projectUuids: string[],
    ): Promise<Map<string, number>> {
        if (projectUuids.length === 0) {
            return new Map();
        }

        const rawResults = await this.projectRepository
            .createQueryBuilder('project')
            .select('project.uuid', 'projectUuid')
            .addSelect('COALESCE(SUM(activeVersion.size), 0)', 'totalSize')
            .leftJoin(
                'project.missions',
                'mission',
                'mission.deletedAt IS NULL',
            )
            .leftJoin('mission.files', 'file', 'file.deletedAt IS NULL')
            .leftJoin(
                'file.activeVersion',
                'activeVersion',
                'activeVersion.deletedAt IS NULL',
            )
            .where('project.uuid = ANY(:projectUuids)', { projectUuids })
            .groupBy('project.uuid')
            .getRawMany<{ projectUuid: string; totalSize: string }>();

        const sizeMap = new Map<string, number>();
        for (const raw of rawResults) {
            const size = Number.parseInt(raw.totalSize) || 0;
            sizeMap.set(raw.projectUuid, size);
        }
        return sizeMap;
    }

    /**
     * Counts the (non-deleted) missions of the given projects.
     *
     * TypeORM v1 removed `QueryBuilder.loadRelationCountAndMap()`, so the counts
     * are fetched with a dedicated aggregate query (the same shape as
     * `_getProjectSizes`) instead of being mapped onto the entity.
     */
    private async _getMissionCounts(
        projectUuids: string[],
    ): Promise<Map<string, number>> {
        if (projectUuids.length === 0) {
            return new Map();
        }

        const rawResults = await this.projectRepository
            .createQueryBuilder('project')
            .select('project.uuid', 'projectUuid')
            .addSelect('COUNT(mission.uuid)', 'missionCount')
            .leftJoin(
                'project.missions',
                'mission',
                'mission.deletedAt IS NULL',
            )
            .where('project.uuid IN (:...projectUuids)', { projectUuids })
            .groupBy('project.uuid')
            .getRawMany<{ projectUuid: string; missionCount: string }>();

        const countMap = new Map<string, number>();
        for (const raw of rawResults) {
            countMap.set(
                raw.projectUuid,
                Number.parseInt(raw.missionCount) || 0,
            );
        }
        return countMap;
    }

    /**
     * Returns the subset of `projectUuids` that `userUuid` has starred.
     *
     * Stars are per user, so they cannot be joined onto the project rows of a
     * shared query without duplicating them; they are fetched for the rows of
     * the current page instead, the same way sizes and mission counts are.
     */
    private async _getStarredProjectUuids(
        projectUuids: string[],
        userUuid: string,
    ): Promise<Set<string>> {
        if (projectUuids.length === 0) {
            return new Set();
        }

        const stars = await this.projectStarRepository
            .createQueryBuilder('star')
            .select('star.projectUuid', 'projectUuid')
            .where('star.userUuid = :userUuid', { userUuid })
            .andWhere('star.projectUuid IN (:...projectUuids)', {
                projectUuids,
            })
            .getRawMany<{ projectUuid: string }>();

        return new Set(stars.map((star) => star.projectUuid));
    }

    /**
     * Restricts the query to the projects `userUuid` has starred.
     *
     * Implemented as a semi-join (`IN (...)`) rather than a join so that the
     * row count of the outer query — and with it the pagination — is not
     * affected.
     */
    private _addStarredFilter(
        query: SelectQueryBuilder<ProjectEntity>,
        userUuid: string,
    ): SelectQueryBuilder<ProjectEntity> {
        const starredUuids = this.projectStarRepository
            .createQueryBuilder('starFilter')
            .select('starFilter.projectUuid')
            .where('starFilter.userUuid = :starredByUserUuid');

        return query
            .andWhere(`project.uuid IN (${starredUuids.getQuery()})`)
            .setParameter('starredByUserUuid', userUuid);
    }

    /**
     * Returns the subset of `projectUuids` that are public, i.e. grant the
     * public access group access.
     */
    private async _getPublicProjectUuids(
        projectUuids: string[],
    ): Promise<Set<string>> {
        if (projectUuids.length === 0) {
            return new Set();
        }

        const publicAccesses = await this.projectAccessRepository
            .createQueryBuilder('access')
            .innerJoin('access.accessGroup', 'accessGroup')
            .innerJoin('access.project', 'accessProject')
            .select('accessProject.uuid', 'projectUuid')
            .where('accessGroup.type = :publicType', {
                publicType: AccessGroupType.PUBLIC,
            })
            .andWhere('accessProject.uuid IN (:...projectUuids)', {
                projectUuids,
            })
            .getRawMany<{ projectUuid: string }>();

        return new Set(publicAccesses.map((access) => access.projectUuid));
    }

    /**
     * Restricts the query to public projects. A semi-join for the same
     * reason as `_addStarredFilter`.
     */
    private _addPublicFilter(
        query: SelectQueryBuilder<ProjectEntity>,
    ): SelectQueryBuilder<ProjectEntity> {
        const publicUuids = this.projectAccessRepository
            .createQueryBuilder('publicAccess')
            .innerJoin('publicAccess.accessGroup', 'publicGroup')
            .select('"publicAccess"."projectUuid"')
            .where('publicGroup.type = :publicGroupType');

        return query
            .andWhere(`project.uuid IN (${publicUuids.getQuery()})`)
            .setParameter('publicGroupType', AccessGroupType.PUBLIC);
    }

    /**
     * One page of the projects `query` matches, sorted by total size, and the
     * number of all matches. Projects without files count as 0, projects of
     * the same size are sorted by uuid.
     *
     * Adding up the files is by far the most expensive part of the list, so
     * the sizes are fetched once and returned for the response as well.
     */
    private async _findPageBySize(
        query: SelectQueryBuilder<ProjectEntity>,
        sortOrder: SortOrder,
        skip: number,
        take: number,
    ): Promise<{
        projects: ProjectEntity[];
        count: number;
        sizes: Map<string, number>;
    }> {
        const matches = await query
            .clone()
            .select('project.uuid', 'uuid')
            .orderBy('project.uuid', 'ASC')
            .getRawMany<{ uuid: string }>();
        const uuids = matches.map((match) => match.uuid);
        const sizes = await this._getProjectSizes(uuids);

        const direction = sortOrder === SortOrder.ASC ? 1 : -1;
        const sizeOf = (uuid: string): number => sizes.get(uuid) ?? 0;
        // a stable sort keeps the uuid order of the query between equal sizes
        uuids.sort((a, b) => direction * (sizeOf(a) - sizeOf(b)));
        // TypeORM, which pages the lists sorted by a column, takes 0 for both
        // as no pagination
        const isPaged = skip > 0 || take > 0;
        const pageUuids = isPaged ? uuids.slice(skip, skip + take) : uuids;

        const projects = await this._withListRelations(
            this.projectRepository
                .createQueryBuilder('project')
                .where('project.uuid = ANY(:pageUuids)', { pageUuids }),
        ).getMany();
        return {
            projects: sortLikeIds(projects, pageUuids),
            count: uuids.length,
            sizes,
        };
    }

    /** One page of the projects `query` matches, sorted by a column. */
    private async _findPage(
        query: SelectQueryBuilder<ProjectEntity>,
        sortBy: string | undefined,
        sortOrder: SortOrder,
        skip: number,
        take: number,
        userUuid: string,
    ): Promise<{ projects: ProjectEntity[]; count: number; sizes?: never }> {
        query = this._withListRelations(query);

        if (sortBy === 'rights') {
            query = query.leftJoinAndSelect(
                ProjectAccessViewEntity,
                'projectAccessView',
                'projectAccessView.projectUuid = project.uuid AND projectAccessView.userUuid = :userUuidForSort',
                { userUuidForSort: userUuid },
            );
        }

        if (sortBy === 'nrOfMissions') {
            query = this._addMissionCountForSorting(query);
        }

        if (sortBy !== undefined) {
            query = addSort(query, FIND_MANY_SORT_KEYS, sortBy, sortOrder);

            // Stable tie-breaker: rows that compare equal on the sort column
            // (projects with the same mission count, most notably the empty
            // ones) would otherwise be free to swap places between two
            // requests, which duplicates and drops rows across LIMIT/OFFSET
            // pages.
            query.addOrderBy('project.uuid', 'ASC');
        }

        const [projects, count] = await query
            .skip(skip)
            .take(take)
            .getManyAndCount();
        return { projects, count };
    }

    private _withListRelations(
        query: SelectQueryBuilder<ProjectEntity>,
    ): SelectQueryBuilder<ProjectEntity> {
        return query
            .leftJoinAndSelect('project.creator', 'creator')
            .leftJoinAndSelect('project.metadataTypes', 'metadataTypes');
    }

    /**
     * Adds the number of (non-deleted) missions of a project as a computed
     * column, so that the database can sort by it.
     *
     * The count is not stored on the project and `_getMissionCounts` only
     * fetches it for the rows of the current page, which is too late for
     * sorting.
     */
    private _addMissionCountForSorting(
        query: SelectQueryBuilder<ProjectEntity>,
    ): SelectQueryBuilder<ProjectEntity> {
        // Correlated: each count is a lookup in the mission index, run only
        // for the projects that pass the access constraints and filters.
        const missionCount = this.projectRepository.manager
            .createQueryBuilder()
            .select('COUNT(countMission.uuid)')
            .from(MissionEntity, 'countMission')
            .where('"countMission"."projectUuid" = "project"."uuid"')
            .andWhere('countMission.deletedAt IS NULL');

        return query.addSelect(
            `(${missionCount.getQuery()})`,
            PROJECT_MISSION_COUNT_SORT_ALIAS,
        );
    }

    async findMany(
        projectUuids: string[],
        projectPatterns: string[],
        sortBy: string | undefined,
        sortOrder: SortOrder,
        skip: number,
        take: number,
        creatorUuid: string | undefined,
        userUuid: string,
        exactMatch = false,
        starredOnly = false,
        publicOnly = false,
    ): Promise<ProjectsDto> {
        let query = addAccessConstraintsToProjectQuery(
            this.projectRepository.createQueryBuilder('project'),
            userUuid,
        );

        query = addProjectFilters(
            query,
            this.projectRepository,
            projectUuids,
            projectPatterns,
            exactMatch,
        );

        if (starredOnly) {
            query = this._addStarredFilter(query, userUuid);
        }

        if (publicOnly) {
            query = this._addPublicFilter(query);
        }

        query = addProjectCreatorFilter(query, creatorUuid);

        const page =
            sortBy === 'size'
                ? await this._findPageBySize(query, sortOrder, skip, take)
                : await this._findPage(
                      query,
                      sortBy,
                      sortOrder,
                      skip,
                      take,
                      userUuid,
                  );
        const { projects, count } = page;

        const foundProjectUuids = projects.map((p) => p.uuid);
        const [sizes, missionCounts, starredUuids, publicUuids] =
            await Promise.all([
                page.sizes ?? this._getProjectSizes(foundProjectUuids),
                this._getMissionCounts(foundProjectUuids),
                this._getStarredProjectUuids(foundProjectUuids, userUuid),
                this._getPublicProjectUuids(foundProjectUuids),
            ]);

        return {
            data: projects.map((element) => {
                const dto =
                    projectEntityToDtoWithMissionCountAndMetadataTypes(element);
                dto.size = sizes.get(element.uuid) ?? 0;
                dto.missionCount = missionCounts.get(element.uuid) ?? 0;
                dto.isStarred = starredUuids.has(element.uuid);
                dto.isPublic = publicUuids.has(element.uuid);
                return dto;
            }),
            count,
            skip,
            take,
        };
    }

    async findOne(
        uuid: string,
        userUuid?: string,
    ): Promise<ProjectWithRequiredMetadataTypesDto> {
        const missionPromise = this.projectRepository
            .createQueryBuilder('project')
            .where('project.uuid = :uuid', { uuid })
            .leftJoinAndSelect('project.creator', 'creator')
            .leftJoinAndSelect('project.metadataTypes', 'metadataTypes')
            .leftJoinAndSelect('project.project_accesses', 'project_accesses')
            .leftJoinAndSelect('project_accesses.accessGroup', 'accessGroup')
            .leftJoinAndSelect('accessGroup.memberships', 'memberships')
            .leftJoinAndSelect('memberships.user', 'user')
            .getOneOrFail();

        const missionCountPromise = this.projectRepository.manager.count(
            MissionEntity,
            { where: { project: { uuid } } },
        );

        const [mission, missionCount] = await Promise.all([
            missionPromise,
            missionCountPromise,
        ]);
        const [sizes, publicUuids] = await Promise.all([
            this._getProjectSizes([uuid]),
            this._getPublicProjectUuids([uuid]),
        ]);
        const starredUuids =
            userUuid === undefined
                ? new Set<string>()
                : await this._getStarredProjectUuids([uuid], userUuid);

        const dto = projectEntityToDtoWithRequiredMetadataTypes(
            mission,
            missionCount,
        );
        dto.size = sizes.get(uuid) ?? 0;
        dto.isStarred = starredUuids.has(uuid);
        dto.isPublic = publicUuids.has(uuid);
        return dto;
    }

    /**
     * Stars a project for a user. Starring an already starred project is a
     * no-op, so that a client that lost the response of an earlier request can
     * safely retry.
     */
    async starProject(
        projectUuid: string,
        userUuid: string,
    ): Promise<ProjectStarDto> {
        const project = await this.projectRepository.findOne({
            where: { uuid: projectUuid },
        });
        if (project === null) {
            throw new NotFoundException('Project not found');
        }

        // The unique index on (user, project) is what actually rules out
        // duplicates; two concurrent requests can both pass the check above.
        await this.projectStarRepository
            .createQueryBuilder()
            .insert()
            .into(ProjectStarEntity)
            .values({
                user: { uuid: userUuid },
                project: { uuid: projectUuid },
            })
            .orIgnore()
            .execute();

        return { projectUuid, isStarred: true };
    }

    /**
     * Removes a user's star from a project. Un-starring a project that is not
     * starred is a no-op, for the same reason as in {@link starProject}.
     *
     * The star is deleted for good rather than soft-deleted: it carries no
     * history worth keeping, and leaving tombstones around would collide with
     * the partial unique index the next time the project is starred.
     */
    async unstarProject(
        projectUuid: string,
        userUuid: string,
    ): Promise<ProjectStarDto> {
        await this.projectStarRepository.delete({
            user: { uuid: userUuid },
            project: { uuid: projectUuid },
        });

        return { projectUuid, isStarred: false };
    }

    async getRecentProjects(
        take: number,
        user: UserEntity,
    ): Promise<RecentProjectDto[]> {
        let readableProjectUuids: string[] | undefined;
        if (!isAdmin(user)) {
            const accesses = await this.dataSource
                .getRepository(ProjectAccessViewEntity)
                .find({
                    // READ is the lowest right, so every row of the view
                    // grants it
                    where: { userUuid: user.uuid },
                    select: { projectUuid: true },
                });
            readableProjectUuids = accesses.map((access) => access.projectUuid);
        }

        const projects = await findRecentProjects(
            this.dataSource.manager,
            take,
            readableProjectUuids,
        );
        return projects.map((project) => ({
            uuid: project.projectUuid,
            name: project.name,
            description: project.description,
            createdAt: project.createdAt,
            updatedAt: project.latestUpdate,
        }));
    }

    async create(
        project: CreateProject,
        auth: AuthHeader,
    ): Promise<ProjectDto> {
        const exists = await this.projectRepository.exists({
            where: { name: ILike(project.name) },
        });
        if (exists) {
            throw new ConflictException(
                'Project with that name already exists',
            );
        }

        // checked up front: errors of the access group creation below are
        // reported as invalid uuids
        const now = Date.now();
        const accessEntries = (project.accessGroups ?? []).map(
            (accessGroup) => {
                assertGrantableAccessRights(accessGroup.rights);
                if ('accessGroupUUID' in accessGroup) {
                    assertValidPublicAccessRights(
                        accessGroup.accessGroupUUID,
                        accessGroup.rights,
                    );
                }
                return {
                    ...accessGroup,
                    expirationDate: parseAccessEnd(
                        accessGroup.expirationDate,
                        'accessGroupUUID' in accessGroup &&
                            isPublicAccessGroup(accessGroup.accessGroupUUID),
                        now,
                    ),
                };
            },
        );
        // a default group listed with an end keeps its default rights but
        // takes the end
        const defaultGroupEnds = new Map<string, Date>();
        for (const entry of accessEntries) {
            if ('accessGroupUUID' in entry && entry.expirationDate) {
                defaultGroupEnds.set(
                    entry.accessGroupUUID,
                    entry.expirationDate,
                );
            }
        }

        const creator = await this.userService.findOneByUUID(
            auth.user.uuid,
            {},
            { memberships: { accessGroup: true } },
        );

        if (creator.memberships === undefined)
            throw new Error('User has no memberships');

        const defaultMemberships = creator.memberships.filter(
            (accessGroupUser) =>
                accessGroupUser.accessGroup?.type !== AccessGroupType.CUSTOM,
        );

        const defaultAccessGroups = defaultMemberships
            .map((ag) => ag.accessGroup)
            .filter((ag) => ag !== undefined);

        // the creator's own access is granted through their primary group,
        // so an end given for the creator by user UUID ends that group
        const creatorEnd = accessEntries.find(
            (entry) => 'userUuid' in entry && entry.userUuid === auth.user.uuid,
        )?.expirationDate;
        const primaryGroup = defaultAccessGroups.find(
            (group) => group.type === AccessGroupType.PRIMARY,
        );
        if (
            creatorEnd &&
            primaryGroup &&
            !defaultGroupEnds.has(primaryGroup.uuid)
        ) {
            defaultGroupEnds.set(primaryGroup.uuid, creatorEnd);
        }

        const metadataTypes = await this.newProjectMetadataTypes(
            project,
            auth.user.uuid,
        );
        const newProject = this.projectRepository.create({
            name: project.name,
            description: project.description,
            creator: creator,
            ...(project.foxglovePreviewEnabled === undefined
                ? {}
                : { foxglovePreviewEnabled: project.foxglovePreviewEnabled }),
            autoRecoverMcap: project.autoRecoverMcap ?? true,
        });

        const accessGroupsDefaultIds = new Set(
            defaultAccessGroups
                .map((ag) => ag.uuid)
                // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
                .filter((id) => id !== undefined),
        );

        const deduplicatedAccessGroups = accessEntries.filter((ag) => {
            return 'accessGroupUUID' in ag
                ? !accessGroupsDefaultIds.has(ag.accessGroupUUID)
                : ag.userUuid !== auth.user.uuid;
        });

        const transactedProject = await this.dataSource.transaction(
            async (manager: EntityManager): Promise<ProjectEntity> => {
                const savedProject = await manager.save(
                    ProjectEntity,
                    newProject,
                );
                for (const metadataType of metadataTypes) {
                    metadataType.project = savedProject;
                }
                await manager.save(MetadataTypeEntity, metadataTypes);
                await this.createDefaultAccessGroups(
                    manager,
                    defaultAccessGroups,
                    savedProject,
                    project.removedDefaultGroups,
                    defaultGroupEnds,
                );

                if (savedProject.autoRecoverMcap) {
                    await this.syncRecoveryTrigger(
                        manager,
                        savedProject.uuid,
                        true,
                        creator.uuid,
                    );
                }

                if (project.accessGroups) {
                    try {
                        await this.createSpecifiedAccessGroups(
                            manager,
                            deduplicatedAccessGroups,
                            savedProject,
                        );
                    } catch {
                        throw new BadRequestException(
                            'Failed to set permissions. One or more user/group UUIDs may be invalid.',
                        );
                    }
                }

                // the same rule as for later access changes: without a
                // group whose delete rights do not end, only an admin could
                // manage the project once the end dates pass
                const hasOwner = await manager.exists(ProjectAccessEntity, {
                    where: {
                        ...ownerGrant,
                        project: { uuid: savedProject.uuid },
                    },
                });
                if (!hasOwner) {
                    throw new ConflictException(
                        'There must be at least one group with delete rights that do not end',
                    );
                }
                const isPublic = await manager.exists(ProjectAccessEntity, {
                    where: {
                        project: { uuid: savedProject.uuid },
                        accessGroup: { uuid: PUBLIC_ACCESS_GROUP.uuid },
                    },
                });
                await this.projectAudit.record(manager, {
                    type: ProjectEventType.PROJECT_CREATED,
                    project: savedProject,
                    actor: creator,
                    details: {
                        description: savedProject.description,
                        visibility: isPublic ? 'public' : 'restricted',
                        metadataTypes: metadataTypes.map((type) => type.name),
                    },
                });
                return savedProject;
            },
        );

        const createdProject = await this.projectRepository.findOneOrFail({
            where: { uuid: transactedProject.uuid },
        });
        return projectEntityToDto(createdProject);
    }

    /**
     * Adds or removes the project's `CORRUPTED_FILE` trigger that runs the
     * MCAP recovery. A new trigger acts for `creatorUuid`, whose rights the
     * dispatch checks against the mission of the corrupted file.
     */
    private async syncRecoveryTrigger(
        manager: EntityManager,
        projectUuid: string,
        enabled: boolean,
        creatorUuid: string,
    ): Promise<void> {
        const where = {
            projectUuid,
            type: TriggerType.CORRUPTED_FILE,
            templateUuid: RECOVER_MCAP_TEMPLATE_UUID,
        };
        if (!enabled) {
            await manager.delete(ActionTriggerEntity, where);
            return;
        }
        if (await manager.exists(ActionTriggerEntity, { where })) return;
        // a deployment without the template has nothing to run
        const hasTemplate = await manager.exists(ActionTemplateEntity, {
            where: { uuid: RECOVER_MCAP_TEMPLATE_UUID },
        });
        if (!hasTemplate) return;
        await manager.insert(ActionTriggerEntity, {
            name: RECOVER_MCAP_TRIGGER_NAME,
            description:
                'Recovers corrupted MCAP files uploaded to this project',
            templateUuid: RECOVER_MCAP_TEMPLATE_UUID,
            projectUuid,
            type: TriggerType.CORRUPTED_FILE,
            config: { patterns: ['*.mcap'] },
            creatorUuid,
        });
    }

    async update(
        uuid: string,
        project: UpdateProject,
        userUuid: string,
    ): Promise<ProjectDto> {
        // names from before the naming rules are kept until they are changed
        const current = await this.projectRepository.findOneOrFail({
            where: { uuid },
        });
        const { name, description } = project;
        if (name !== undefined && name !== current.name) {
            const nameError = getNameValidationError(name, 'Project name');
            if (nameError) throw new BadRequestException(nameError);

            const exists = await this.projectRepository.exists({
                where: { name: ILike(name), uuid: Not(uuid) },
            });
            if (exists) {
                throw new ConflictException(
                    'Project with that name already exists',
                );
            }
        }

        const changes = Object.fromEntries(
            Object.entries({
                name,
                description,
                autoConvert: project.autoConvert,
                foxglovePreviewEnabled: project.foxglovePreviewEnabled,
                autoRecoverMcap: project.autoRecoverMcap,
            }).filter(([, value]) => value !== undefined),
        );

        await this.dataSource.transaction(async (manager) => {
            // the values the change replaces, read under the lock
            const before = await manager.findOneOrFail(ProjectEntity, {
                where: { uuid },
                lock: { mode: 'pessimistic_write' },
            });
            if (Object.keys(changes).length > 0) {
                await manager.update(ProjectEntity, uuid, changes);
            }
            const { name: renamed, ...updated } = changedFields(
                before,
                changes,
            );
            const actor = { uuid: userUuid };
            await this.projectAudit.record(
                manager,
                ...(renamed
                    ? [
                          {
                              type: ProjectEventType.PROJECT_RENAMED,
                              project: { uuid, name: before.name },
                              actor,
                              details: { name: renamed },
                          },
                      ]
                    : []),
                ...(Object.keys(updated).length > 0
                    ? [
                          {
                              type: ProjectEventType.PROJECT_UPDATED,
                              project: {
                                  uuid,
                                  name:
                                      (renamed?.after as string | undefined) ??
                                      before.name,
                              },
                              actor,
                              details: updated,
                          },
                      ]
                    : []),
            );
            // The trigger is what dispatches, the column only remembers the
            // choice: both change together.
            if (project.autoRecoverMcap !== undefined) {
                await this.syncRecoveryTrigger(
                    manager,
                    uuid,
                    project.autoRecoverMcap,
                    userUuid,
                );
            }
        });
        const updatedProject = await this.projectRepository.findOneOrFail({
            where: { uuid },
        });
        return projectEntityToDto(updatedProject);
    }

    /**
     * The metadata fields of a new project: the ones given in `metadataTypes`
     * plus copies of `requiredMetadataTypes` (uuids of fields of projects the
     * user can read), which become required. Names are unique per project,
     * ignoring case; the first spelling wins.
     */
    private async newProjectMetadataTypes(
        project: CreateProject,
        userUuid: string,
    ): Promise<MetadataTypeEntity[]> {
        const fields: MetadataTypeEntity[] = [];
        const taken = new Set<string>();
        const add = (field: Partial<MetadataTypeEntity> & { name: string }) => {
            const name = field.name.trim();
            if (taken.has(name.toLowerCase())) {
                throw new ConflictException(
                    `Metadata field "${name}" is given twice. Names are ` +
                        'unique per project, regardless of type and case.',
                );
            }
            taken.add(name.toLowerCase());
            fields.push(this.metadataTypeRepository.create({ ...field, name }));
        };

        for (const field of project.metadataTypes ?? []) {
            add({
                name: field.name,
                datatype: field.type,
                description: field.description,
                required: field.required ?? false,
            });
        }

        // `requiredTags` is a deprecated alias kept for old clients; the
        // canonical field wins when both are given.
        const copyUUIDs =
            project.requiredMetadataTypes ?? project.requiredTags ?? [];
        if (copyUUIDs.length > 0) {
            const found = await this.metadataTypeRepository.find({
                where: { uuid: In(copyUUIDs) },
                relations: { project: true },
            });
            const sourceProjectUUIDs = [
                ...new Set(found.map((type) => type.project?.uuid ?? '')),
            ];
            const readableProjects =
                sourceProjectUUIDs.length === 0
                    ? []
                    : await addAccessConstraintsToProjectQuery(
                          this.projectRepository
                              .createQueryBuilder('project')
                              .where('project.uuid IN (:...uuids)', {
                                  uuids: sourceProjectUUIDs,
                              }),
                          userUuid,
                      ).getMany();
            const readable = new Set(
                readableProjects.map((readableProject) => readableProject.uuid),
            );
            const sources = found.filter((type) =>
                readable.has(type.project?.uuid ?? ''),
            );
            if (sources.length !== new Set(copyUUIDs).size) {
                throw new NotFoundException(
                    'Some of the metadata types to copy do not exist or are ' +
                        'in projects you cannot read',
                );
            }
            for (const source of sources) {
                if (taken.has(source.name.toLowerCase())) continue;
                add({
                    name: source.name,
                    datatype: source.datatype,
                    description: source.description,
                    required: true,
                });
            }
        }
        return fields;
    }

    async deleteProject(uuid: string, actor: UserEntity): Promise<void> {
        await this.dataSource.transaction(
            async (transactionalEntityManager) => {
                const project = await transactionalEntityManager.findOne(
                    ProjectEntity,
                    { where: { uuid }, lock: { mode: 'pessimistic_write' } },
                );

                // Check if there are any missions with that project
                const missionCount = await transactionalEntityManager.count(
                    MissionEntity,
                    { where: { project: { uuid } } },
                );

                if (missionCount > 0) {
                    throw new ConflictException(
                        // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
                        `Project has ${missionCount} missions. Please delete them first.`,
                    );
                }

                // explicitly soft-delete related categories since 'onDelete: CASCADE'
                // only applies to hard deletes at the DB level
                await transactionalEntityManager.softDelete(CategoryEntity, {
                    project: { uuid },
                });

                const deleteResult =
                    await transactionalEntityManager.softDelete(ProjectEntity, {
                        uuid,
                    });

                // If no rows were affected, the project UUID didn't exist.
                if (deleteResult.affected === 0 || !project) {
                    throw new NotFoundException(
                        `Project with UUID ${uuid} not found.`,
                    );
                }
                await this.projectAudit.record(transactionalEntityManager, {
                    type: ProjectEventType.PROJECT_DELETED,
                    project,
                    actor,
                });
            },
        );
    }

    async createDefaultAccessGroups(
        manager: EntityManager,
        accessGroups: AccessGroupEntity[],
        project: ProjectEntity,
        removedDefaultGroups?: string[],
        ends = new Map<string, Date>(),
    ): Promise<(ProjectAccessEntity | undefined)[]> {
        // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
        if (!removedDefaultGroups) {
            removedDefaultGroups = [];
        }

        return await Promise.all(
            accessGroups.map(async (accessGroup) => {
                let rights = AccessGroupRights.WRITE;

                switch (accessGroup.type) {
                    case AccessGroupType.AFFILIATION: {
                        if (removedDefaultGroups.includes(accessGroup.uuid)) {
                            return;
                        }
                        // @ts-ignore
                        rights = this.config.access_groups.find((group) => {
                            return group.uuid === accessGroup.uuid;
                        }).rights;
                        break;
                    }

                    case AccessGroupType.PRIMARY: {
                        rights = AccessGroupRights.DELETE;
                    }
                }

                const projectAccess = this.projectAccessRepository.create({
                    rights,
                    accessGroup,
                    project: project,
                    expirationDate: ends.get(accessGroup.uuid) ?? null,
                });
                return manager.save(ProjectAccessEntity, projectAccess);
            }),
        );
    }

    async createSpecifiedAccessGroups(
        manager: EntityManager,
        accessGroups: (
            | {
                  accessGroupUUID: string;
                  rights: AccessGroupRights;
                  expirationDate?: Date | null;
              }
            | {
                  userUuid: string;
                  rights: AccessGroupRights;
                  expirationDate?: Date | null;
              }
        )[],
        project: ProjectEntity,
    ): Promise<Awaited<ProjectAccessEntity>[]> {
        return await Promise.all(
            accessGroups.map(async (accessGroup) => {
                let accessGroupDB: AccessGroupEntity;
                if ('accessGroupUUID' in accessGroup) {
                    accessGroupDB =
                        await this.accessGroupRepository.findOneOrFail({
                            where: {
                                uuid: accessGroup.accessGroupUUID,
                            },
                        });
                } else if ('userUuid' in accessGroup) {
                    accessGroupDB =
                        await this.accessGroupRepository.findOneOrFail({
                            where: {
                                memberships: {
                                    user: [
                                        {
                                            uuid: accessGroup.userUuid,
                                        },
                                    ],
                                },
                                type: AccessGroupType.PRIMARY,
                            },
                        });
                } else {
                    throw new ConflictException(
                        'Neither accessGroupUUID nor userUuid is present in accessGroup',
                    );
                }
                const projectAccess = this.projectAccessRepository.create({
                    rights: accessGroup.rights,
                    accessGroup: accessGroupDB,
                    project: project,
                    expirationDate: accessGroup.expirationDate ?? null,
                });
                return manager.save(ProjectAccessEntity, projectAccess);
            }),
        );
    }

    async getDefaultRights(auth: AuthHeader): Promise<DefaultRights> {
        const creator = await this.userService.findOneByUUID(
            auth.user.uuid,
            {},
            { memberships: { accessGroup: true } },
        );

        if (creator.memberships === undefined)
            throw new Error('User has no memberships');

        const defaultRights: (DefaultRightDto | undefined)[] =
            await Promise.all(
                creator.memberships
                    .map((membership) => membership.accessGroup)
                    .map(async (right) => {
                        if (right === undefined) return;

                        const name = right.name;
                        let memberCount = 1;
                        let _rights: AccessGroupRights | undefined =
                            AccessGroupRights.WRITE;

                        switch (right.type) {
                            case AccessGroupType.AFFILIATION: {
                                _rights =
                                    this.config.access_groups.find(
                                        (group) => group.uuid === right.uuid,
                                    )?.rights ?? undefined;

                                // Catch the case where there are no default rights
                                // defined for the affiliation group
                                if (_rights === undefined) return;

                                memberCount =
                                    await this.userService.getMemberCount(
                                        right.uuid,
                                    );
                                break;
                            }
                            case AccessGroupType.PRIMARY: {
                                _rights = AccessGroupRights.DELETE;
                                break;
                            }
                            case AccessGroupType.CUSTOM: {
                                return;
                            }
                        }

                        return {
                            name,
                            uuid: right.uuid,
                            memberCount,
                            rights: _rights,
                            type: right.type,
                        };
                    }),
            );

        const defaultRightsFiltered = defaultRights.filter(
            (right) => right !== undefined,
        );

        return {
            data: defaultRightsFiltered,
            count: defaultRightsFiltered.length,
            skip: 0,
            take: defaultRightsFiltered.length,
        };
    }
}

/**
 * The end of a new access entry, sent as a date-time string. The entries are
 * plain objects, so the string is checked here rather than by the DTO.
 */
function parseAccessEnd(
    value: unknown,
    isPublic: boolean,
    now: number,
): Date | null {
    if (value === undefined || value === null) return null;
    const end = new Date(value as string);
    if (typeof value !== 'string' || Number.isNaN(end.getTime())) {
        throw new BadRequestException('Invalid end of access');
    }
    if (isPublic) {
        throw new BadRequestException('Public access cannot have an end date');
    }
    if (end.getTime() <= now) {
        throw new BadRequestException(
            'The end of access must be in the future',
        );
    }
    return end;
}
