import {
    addAccessConstraintsToMissionQuery,
    addAccessConstraintsToProjectQuery,
} from '@/endpoints/auth/auth-helper';
import { isAdmin } from '@/endpoints/auth/key-scope';
import { AuthHeader } from '@/endpoints/auth/parameter-decorator';
import {
    missionEntityToFlatDto,
    missionEntityToMinimumDto,
} from '@/serialization';
import {
    CreateMission,
    FlatMissionDto,
    MinimumMissionsDto,
    MissionQueryDto,
    MissionsDto,
} from '@kleinkram/api-dto';
import { ActionTriggerEntity } from '@kleinkram/backend-common/entities/action/action-trigger.entity';
import { ActionEntity } from '@kleinkram/backend-common/entities/action/action.entity';
import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import { IngestionJobEntity } from '@kleinkram/backend-common/entities/file/ingestion-job.entity';
import { MetadataTypeEntity } from '@kleinkram/backend-common/entities/metadata/metadata-type.entity';
import { MissionEntity } from '@kleinkram/backend-common/entities/mission/mission.entity';
import { ProjectEntity } from '@kleinkram/backend-common/entities/project/project.entity';
import { UserEntity } from '@kleinkram/backend-common/entities/user/user.entity';
import {
    ActionState,
    DataType,
    DateField,
    ProjectEventType,
} from '@kleinkram/shared';
import {
    BadRequestException,
    ConflictException,
    ForbiddenException,
    Inject,
    Injectable,
    NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { isUUID } from 'class-validator';
import {
    Brackets,
    EntityManager,
    In,
    Not,
    QueryFailedError,
    Repository,
    SelectQueryBuilder,
} from 'typeorm';
import logger from '../logger';
import { softDeleteFiles } from './file-deletion';
import { isEmptyMetadataValue } from './metadata-values';
import { MetadataService } from './metadata.service';
import { ProjectAuditService } from './project-audit.service';
import { updateStorageTags } from './storage-tags';
import { UserService } from './user.service';
import {
    addInstantRangeFilter,
    addMissionFilters,
    addProjectFilters,
    addRecordedRangeFilter,
    addSort,
    escapeLike,
    getMissionFileStats,
} from './utilities';

import { SortOrder } from '@kleinkram/api-dto';
import {
    contentDisposition,
    OPAQUE_CONTENT_TYPE,
} from '@kleinkram/backend-common/modules/storage/response-headers';
import { IStorageBucket } from '@kleinkram/backend-common/modules/storage/types';

const fileCount = (count: number): string =>
    count === 1 ? '1 file' : `${count.toString()} files`;

/** Postgres errors of a deletion that ran into another change. */
const RAN_INTO_ANOTHER_CHANGE = new Set([
    '40P01', // deadlock detected
    '55P03', // lock not available
]);

/**
 * Number of files of a mission, same definition as the `fileCount` of
 * {@link getMissionFileStats}, so that the sort order matches the displayed value.
 */
const MISSION_FILE_COUNT_SQL = `(SELECT COUNT(file.uuid) FROM file_entity file WHERE file."missionUuid" = "mission"."uuid" AND file."deletedAt" IS NULL)`;

/**
 * Total file size of a mission, same definition as the `fileSize` of
 * {@link getMissionFileStats}.
 */
const MISSION_SIZE_SQL = `(SELECT COALESCE(SUM(version.size), 0) FROM file_entity file JOIN file_version_entity version ON version.uuid = file."activeVersionUuid" AND version."deletedAt" IS NULL WHERE file."missionUuid" = "mission"."uuid" AND file."deletedAt" IS NULL)`;

/**
 * Number of metadata types required by the project of a mission that are not
 * set on the mission, i.e. what the "Metadata Verification" column shows.
 */
const MISSION_MISSING_METADATA_SQL = `(SELECT COUNT(*) FROM metadata_type requiredType
    WHERE requiredType."projectUuid" = "mission"."projectUuid" AND requiredType.required AND requiredType."deletedAt" IS NULL
    AND NOT EXISTS (SELECT 1 FROM metadata setMetadata WHERE setMetadata."missionUuid" = "mission"."uuid" AND setMetadata."metadataTypeUuid" = requiredType.uuid AND setMetadata."deletedAt" IS NULL))`;

const FIND_MANY_SORT_KEYS = {
    name: 'mission.name',
    missionName: 'mission.name',
    projectName: 'project.name',
    creator: 'creator.name',
    creatorName: 'creator.name',
    createdAt: 'mission.createdAt',
    updatedAt: 'mission.updatedAt',
    filesCount: MISSION_FILE_COUNT_SQL,
    size: MISSION_SIZE_SQL,
    missingMetadata: MISSION_MISSING_METADATA_SQL,
    recordingStartDate: 'mission.recordingStartDate',
    recordingEndDate: 'mission.recordingEndDate',
};

const NULLABLE_SORT_KEYS: ReadonlySet<string> = new Set([
    'recordingStartDate',
    'recordingEndDate',
]);

/** `sortBy=metadata:<metadataTypeUuid>` sorts by a metadata type's values. */
const METADATA_SORT_PREFIX = 'metadata:';

/** The column of the `metadata` table a data type keeps its values in. */
const METADATA_VALUE_COLUMN: Partial<Record<DataType, string>> = {
    [DataType.STRING]: 'STRING',
    [DataType.LINK]: 'STRING',
    [DataType.NUMBER]: 'NUMBER',
    [DataType.BOOLEAN]: 'BOOLEAN',
    [DataType.DATE]: 'DATE',
    [DataType.LOCATION]: 'LOCATION',
};

/**
 * Orders the missions of a page like the (already sorted and paginated) ids
 * they were fetched by, so that the sorting only has to happen once.
 */
const sortLikeIds = (
    missions: MissionEntity[],
    ids: string[],
): MissionEntity[] => {
    const position = new Map(ids.map((id, index) => [id, index]));
    // eslint-disable-next-line unicorn/no-array-sort
    return [...missions].sort(
        (a, b) => (position.get(a.uuid) ?? 0) - (position.get(b.uuid) ?? 0),
    );
};

/** States of an action that hasn't finished yet. */
const RUNNING_ACTION_STATES = [
    ActionState.PENDING,
    ActionState.STARTING,
    ActionState.PROCESSING,
    ActionState.STOPPING,
];

@Injectable()
export class MissionService {
    constructor(
        @InjectRepository(MissionEntity)
        private missionRepository: Repository<MissionEntity>,
        @InjectRepository(ProjectEntity)
        private projectRepository: Repository<ProjectEntity>,
        @InjectRepository(UserEntity)
        private userRepository: Repository<UserEntity>,
        private userService: UserService,
        private metadataService: MetadataService,
        @Inject('DataStorageBucket')
        private readonly dataStorage: IStorageBucket,
        private readonly projectAudit: ProjectAuditService,
    ) {}

    async create(
        createMission: CreateMission,
        auth: AuthHeader,
    ): Promise<FlatMissionDto> {
        const creator = await this.userService.findOneByUUID(
            auth.user.uuid,
            {},
            {},
        );
        const project = await this.projectRepository.findOneOrFail({
            where: { uuid: createMission.projectUUID },
            relations: {
                metadataTypes: true,
            },
        });

        // `tags` / `ignoreTags` are deprecated aliases kept for old clients;
        // the canonical fields win when both are given.
        // An empty or whitespace-only value means "not set", as when a
        // mission's metadata is saved later: it is not written and does not
        // satisfy a requirement.
        // The keys are metadata type UUIDs; the database returns them in
        // lowercase, so they are compared in lowercase.
        const metadata = Object.fromEntries(
            Object.entries(createMission.metadata ?? createMission.tags ?? {})
                .filter(([, value]) => !isEmptyMetadataValue(value))
                .map(([key, value]) => [key.toLowerCase(), value]),
        );
        const ignoreMissingMetadata =
            createMission.ignoreMissingMetadata ??
            createMission.ignoreTags ??
            false;

        if (!ignoreMissingMetadata) {
            const missingMetadataTypes = (project.metadataTypes ?? []).filter(
                (metadataType: MetadataTypeEntity) =>
                    metadataType.required && !(metadataType.uuid in metadata),
            );
            if (missingMetadataTypes.length > 0) {
                const missingNames = missingMetadataTypes
                    .map(
                        (metadataType: MetadataTypeEntity) => metadataType.name,
                    )
                    .join(', ');
                throw new ConflictException(
                    `All required metadata must be provided for the mission. Missing metadata: ${
                        missingNames
                    }`,
                );
            } else {
                logger.info('All required metadata is provided');
            }
        }

        // verify that the no mission with the same name exists in the project
        const exists = await this.missionRepository.exists({
            where: {
                name: createMission.name,
                project: {
                    uuid: createMission.projectUUID,
                },
            },
        });
        if (exists) {
            throw new ConflictException(
                `Mission with that name already exists in the project '${project.name}'`,
            );
        }

        // every value is checked before the mission is saved, so a bad value
        // can't leave a half-created mission behind
        await this.metadataService.validateValues(metadata, project.uuid);

        const mission = this.missionRepository.create({
            name: createMission.name,
            project: project,
            creator,
        });
        const newMission = await this.missionRepository.save(mission);
        await Promise.all(
            Object.entries(metadata).map(async ([metadataTypeUUID, value]) => {
                return this.metadataService.addMetadata(
                    newMission.uuid,
                    metadataTypeUUID,
                    value,
                );
            }),
        );
        const fieldNames = new Map(
            (project.metadataTypes ?? []).map((type) => [type.uuid, type.name]),
        );
        await this.projectAudit.log({
            type: ProjectEventType.MISSION_CREATED,
            project,
            mission: newMission,
            actor: creator,
            details: {
                metadata: Object.fromEntries(
                    Object.entries(metadata).map(([uuid, value]) => [
                        fieldNames.get(uuid) ?? uuid,
                        value,
                    ]),
                ),
            },
        });
        return this.missionRepository
            .findOneOrFail({
                where: { uuid: newMission.uuid },
                relations: {
                    project: true,
                    creator: true,
                    metadata: { metadataType: true },
                },
            })
            .then((m) => missionEntityToFlatDto(m));
    }

    /**
     * `startDate`/`endDate` of a mission query: missions whose recording
     * overlaps the range, or that were created in it.
     */
    private addDateRangeFilter<T extends MissionEntity>(
        query: SelectQueryBuilder<T>,
        { startDate, endDate, dateField }: MissionQueryDto,
    ): SelectQueryBuilder<T> {
        switch (dateField ?? DateField.RECORDED) {
            case DateField.RECORDED: {
                return addRecordedRangeFilter(
                    query,
                    'mission.recordingStartDate',
                    'mission.recordingEndDate',
                    startDate,
                    endDate,
                );
            }
            case DateField.CREATED: {
                return addInstantRangeFilter(
                    query,
                    'mission.createdAt',
                    startDate,
                    endDate,
                );
            }
            default: {
                throw new BadRequestException(
                    'Missions can be filtered by the recorded or created date only',
                );
            }
        }
    }

    /**
     * The sort expression of `sortBy=metadata:<metadataTypeUuid>`, keyed by
     * that sort key, or undefined for any other sort key. The metadata type
     * must belong to the one project the query is filtered by: types are per
     * project, so a column of them only exists within a project.
     */
    private async metadataSortKey(
        sortField: string,
        projectUuids: string[],
        user: UserEntity,
        apiKeyMissionUuid: string | undefined,
    ): Promise<Record<string, string> | undefined> {
        if (!sortField.startsWith(METADATA_SORT_PREFIX)) return undefined;
        const typeUuid = sortField
            .slice(METADATA_SORT_PREFIX.length)
            .toLowerCase();
        if (!isUUID(typeUuid)) {
            throw new BadRequestException(
                `Invalid sortBy key: ${sortField}, expected metadata:<metadataTypeUuid>`,
            );
        }
        if (projectUuids.length !== 1) {
            throw new BadRequestException(
                'Sorting by metadata needs exactly one project (projectUuid)',
            );
        }
        // a project the caller cannot see answers like one without the type
        const metadataType = (await this.canSeeProject(
            projectUuids[0],
            user,
            apiKeyMissionUuid,
        ))
            ? await this.missionRepository.manager.findOne(MetadataTypeEntity, {
                  where: { uuid: typeUuid, project: { uuid: projectUuids[0] } },
              })
            : null;
        const column =
            metadataType && METADATA_VALUE_COLUMN[metadataType.datatype];
        if (!column) {
            throw new BadRequestException(
                `Metadata type ${typeUuid} of this project can't be sorted by`,
            );
        }
        // the uuid is validated above and comes from the database
        return {
            [sortField]: `(SELECT sortMetadata."${column}" FROM metadata sortMetadata WHERE sortMetadata."missionUuid" = "mission"."uuid" AND sortMetadata."metadataTypeUuid" = '${metadataType.uuid}' AND sortMetadata."deletedAt" IS NULL ORDER BY sortMetadata."createdAt" DESC LIMIT 1)`,
        };
    }

    /**
     * Whether the caller can see the project, or through mission access or an
     * API key at least one of its missions.
     */
    private async canSeeProject(
        projectUuid: string | undefined,
        user: UserEntity,
        apiKeyMissionUuid: string | undefined,
    ): Promise<boolean> {
        if (projectUuid === undefined) return false;
        if (apiKeyMissionUuid === undefined) {
            if (isAdmin(user)) return true;
            const projectQuery = addAccessConstraintsToProjectQuery(
                this.projectRepository
                    .createQueryBuilder('project')
                    .where('project.uuid = :projectUuid', { projectUuid }),
                user.uuid,
            );
            if (await projectQuery.getExists()) return true;
        }
        let missionQuery = this.missionRepository
            .createQueryBuilder('mission')
            .leftJoin('mission.project', 'project')
            .where('project.uuid = :projectUuid', { projectUuid });
        if (apiKeyMissionUuid !== undefined) {
            missionQuery.andWhere('mission.uuid = :apiKeyMissionUuid', {
                apiKeyMissionUuid,
            });
        }
        if (!isAdmin(user)) {
            missionQuery = addAccessConstraintsToMissionQuery(
                missionQuery,
                user.uuid,
            );
        }
        return missionQuery.getExists();
    }

    async findOne(uuid: string): Promise<FlatMissionDto> {
        const [mission, stats] = await Promise.all([
            this.missionRepository.findOneOrFail({
                where: { uuid },
                relations: {
                    project: true,
                    creator: true,
                    metadata: { metadataType: true },
                },
            }),
            getMissionFileStats(this.missionRepository.manager, [uuid]),
        ]);

        mission.fileCount = stats.get(uuid)?.fileCount ?? 0;
        mission.size = stats.get(uuid)?.fileSize ?? 0;
        return missionEntityToFlatDto(mission);
    }

    async findMany(
        query: MissionQueryDto,
        userUuid: string,
        apiKeyMissionUuid?: string,
    ): Promise<MissionsDto | MinimumMissionsDto> {
        const user = await this.userRepository.findOneOrFail({
            where: { uuid: userUuid },
        });

        // `uuid` is the backwards-compatible *project* filter, not a mission.
        const requestedMissionUuids = query.missionUuids ?? [];

        if (apiKeyMissionUuid !== undefined) {
            const foreignMissionUuids = requestedMissionUuids.filter(
                (missionUuid) => missionUuid !== apiKeyMissionUuid,
            );

            if (foreignMissionUuids.length > 0) {
                throw new ForbiddenException(
                    `API key is scoped to mission ${apiKeyMissionUuid} and cannot access ` +
                        `the following missions: ${foreignMissionUuids.join(', ')}`,
                );
            }
        }

        let idQuery = this.missionRepository
            .createQueryBuilder('mission')
            .select('mission.uuid')
            .leftJoin('mission.project', 'project')
            .leftJoin('mission.creator', 'creator')
            .leftJoin('mission.metadata', 'metadata')
            .leftJoin('metadata.metadataType', 'metadataType');

        if (apiKeyMissionUuid !== undefined) {
            idQuery.andWhere('mission.uuid = :apiKeyMissionUuid', {
                apiKeyMissionUuid,
            });
        }

        if (!isAdmin(user)) {
            idQuery = addAccessConstraintsToMissionQuery(idQuery, userUuid);
        }

        // Unify single-project filters with projectUuids
        const projectUuid = query.projectUuid ?? query.uuid;
        const projectUuids =
            query.projectUuids ?? (projectUuid ? [projectUuid] : []);

        idQuery = addProjectFilters(
            idQuery,
            this.projectRepository,
            projectUuids,
            query.projectPatterns ?? [],
            query.exactMatch === 'true',
        );

        idQuery = addMissionFilters(
            idQuery,
            this.missionRepository,
            query.missionUuids ?? [],
            query.missionPatterns ?? [],
            query.metadata ?? {},
        );

        if (query.search) {
            const tokens = query.search.trim().split(/\s+/);
            for (const [index, token] of tokens.entries()) {
                idQuery.andWhere(
                    `mission.name ILIKE :search_${String(index)}`,
                    {
                        [`search_${String(index)}`]: `%${escapeLike(token)}%`,
                    },
                );
            }
        }

        idQuery = this.addDateRangeFilter(idQuery, query);

        const sortField = query.sortBy ?? 'createdAt';
        let order = query.sortOrder;
        if (query.sortDirection) {
            order =
                query.sortDirection === 'DESC' ? SortOrder.DESC : SortOrder.ASC;
        }

        const metadataSort = await this.metadataSortKey(
            sortField,
            projectUuids,
            user,
            apiKeyMissionUuid,
        );
        idQuery = addSort(
            idQuery,
            { ...FIND_MANY_SORT_KEYS, ...metadataSort },
            sortField,
            order,
            metadataSort
                ? new Set([...NULLABLE_SORT_KEYS, sortField])
                : NULLABLE_SORT_KEYS,
        );

        // Missions without a value share the last place, newest first.
        if (metadataSort || NULLABLE_SORT_KEYS.has(sortField)) {
            idQuery.addOrderBy('mission.createdAt', 'DESC');
        }
        // Stable tie-breaker: without it, rows that compare equal on the sort
        // column (e.g. missions created in the same instant) can be returned in
        // a different order for every page, which duplicates and drops rows
        // across LIMIT/OFFSET pages.
        idQuery.addOrderBy('mission.uuid', 'ASC');

        // Get distinct mission UUIDs. Project and creator are grouped as well
        // (one of each per mission), so that their columns can be sorted by.
        idQuery
            .groupBy('mission.uuid')
            .addGroupBy('project.uuid')
            .addGroupBy('creator.uuid');

        // Get count before pagination
        const count = await idQuery.getCount();
        const take = query.take;
        const skip = query.skip;

        // `take`/`skip` are only translated into LIMIT/OFFSET by TypeORM when
        // the query has no joins; this query has several, so they would be
        // silently dropped and every page would return all missions.
        // `limit`/`offset` are always emitted.
        idQuery.limit(take).offset(skip);

        const missionIds = await idQuery.getRawMany();

        if (missionIds.length === 0) {
            return {
                data: [],
                count,
                skip,
                take,
            };
        }

        const mappedMissionIds = missionIds.map(
            (m: { mission_uuid: string }) => m.mission_uuid,
        );

        if (query.minimal) {
            // Minimal projection logic (does not fetch metadata or file stats)
            const dataQuery = this.missionRepository
                .createQueryBuilder('mission')
                .leftJoinAndSelect('mission.project', 'project')
                .leftJoinAndSelect('mission.creator', 'creator')
                .where('mission.uuid IN (:...mappedMissionIds)', {
                    mappedMissionIds,
                });

            const missions = sortLikeIds(
                await dataQuery.getMany(),
                mappedMissionIds,
            );

            return {
                data: missions.map((element) =>
                    missionEntityToMinimumDto(element),
                ),
                count,
                skip,
                take,
            };
        }

        // Full projection logic (similar to standard findMany/findMissionByProject)
        const dataQuery = this.missionRepository
            .createQueryBuilder('mission')
            .leftJoinAndSelect('mission.project', 'project')
            .leftJoinAndSelect('mission.creator', 'creator')
            .leftJoinAndSelect('mission.metadata', 'metadata')
            .leftJoinAndSelect('metadata.metadataType', 'metadataType')
            .where('mission.uuid IN (:...mappedMissionIds)', {
                mappedMissionIds,
            });

        const [entities, statsMap] = await Promise.all([
            dataQuery.getMany(),
            getMissionFileStats(
                this.missionRepository.manager,
                mappedMissionIds,
            ),
        ]);
        const missions = sortLikeIds(entities, mappedMissionIds);

        for (const mission of missions) {
            const stats = statsMap.get(mission.uuid);
            mission.fileCount = stats?.fileCount ?? 0;
            mission.size = stats?.fileSize ?? 0;
        }

        return {
            data: missions.map((element) => {
                const dto = missionEntityToFlatDto(element);
                dto.filesCount = element.fileCount ?? 0;
                dto.size = element.size ?? 0;
                return dto;
            }),
            count,
            skip,
            take,
        };
    }

    async moveMission(
        missionUUID: string,
        projectUUID: string,
        actor: UserEntity,
    ): Promise<void> {
        // Validate that the target project exists
        const projectExists = await this.projectRepository.exists({
            where: { uuid: projectUUID },
        });
        if (!projectExists) {
            throw new ConflictException('Target project not found');
        }

        // verify that the no mission with the same name exists in the project
        const mission = await this.missionRepository.findOneOrFail({
            where: { uuid: missionUUID },
            relations: {
                files: true,
            },
        });

        const exists = await this.missionRepository.exists({
            where: { name: mission.name, project: { uuid: projectUUID } },
        });
        if (exists) {
            throw new ConflictException(
                'Mission with that name already exists in the project',
            );
        }

        // the metadata values move to the target project's fields
        await this.metadataService.moveMissionToProject(
            missionUUID,
            projectUUID,
            actor,
        );

        if (mission.files === undefined) throw new Error('Files not loaded');

        // the move is saved: tags are best effort from here on
        await Promise.all(
            mission.files.map(async (file) =>
                updateStorageTags(this.dataStorage, file, {
                    filename: file.filename,
                    missionUuid: missionUUID,
                    projectUuid: projectUUID,
                }),
            ),
        );
    }

    async deleteMission(uuid: string, actor: UserEntity): Promise<void> {
        await this.deleteMissionsWithFiles([uuid], actor, {
            requireEmpty: true,
        });
    }

    /**
     * Deletes the missions together with their files, all or none. Their
     * triggers are deleted with them; their actions stay as history and are
     * hidden together with the missions.
     *
     * With `requireEmpty`, a mission that has files is not deleted at all.
     * With `expectedFileCount`, nothing is deleted unless the missions hold
     * exactly that many files: the caller confirmed deleting those, not files
     * that arrived since.
     */
    async deleteMissionsWithFiles(
        uuids: readonly string[],
        actor: UserEntity,
        {
            requireEmpty = false,
            expectedFileCount,
        }: { requireEmpty?: boolean; expectedFileCount?: number } = {},
    ): Promise<void> {
        const missionUuids = [...new Set(uuids)];
        missionUuids.sort();
        if (missionUuids.length === 0) return;

        await this.missionRepository.manager
            .transaction(async (manager) => {
                // Files before missions, in the order moves and file deletions
                // take them.
                await this.lockFilesOfMissions(manager, missionUuids);
                // Exclusive, in uuid order: new files and actions refer to the
                // mission under a key share lock, so whatever is being added
                // either is counted below or sees afterwards that the mission is
                // gone.
                const locked = await manager
                    .createQueryBuilder(MissionEntity, 'mission')
                    .select('mission.uuid')
                    .where('mission.uuid IN (:...missionUuids)', {
                        missionUuids,
                    })
                    .orderBy('mission.uuid')
                    .setLock('pessimistic_write')
                    .getMany();
                if (locked.length !== missionUuids.length) {
                    throw new NotFoundException(
                        'Some missions were not found, none were deleted',
                    );
                }
                // Again for files that arrived in between. Whoever holds one of
                // them may be waiting for a mission locked above.
                const fileUuids = await this.lockFilesOfMissions(
                    manager,
                    missionUuids,
                    { noWait: true },
                );
                if (requireEmpty && fileUuids.length > 0) {
                    throw new ConflictException(
                        'Mission cannot be deleted because it contains files',
                    );
                }
                if (
                    expectedFileCount !== undefined &&
                    fileUuids.length !== expectedFileCount
                ) {
                    throw new ConflictException(
                        `The missions contain ${fileCount(fileUuids.length)}, not ${fileCount(expectedFileCount)}. None were deleted. Check the files and try again.`,
                    );
                }
                // read again under the lock, so the events name the missions and
                // projects as they are when they are deleted
                const missions = await manager.find(MissionEntity, {
                    where: { uuid: In(missionUuids) },
                    relations: { project: true },
                });

                await this.assertNoRunningActions(manager, missions);

                const files = await manager.find(FileEntity, {
                    where: { mission: { uuid: In(missionUuids) } },
                    select: { uuid: true, mission: { uuid: true } },
                    relations: { mission: true },
                });
                await softDeleteFiles(
                    manager,
                    files.map((file) => file.uuid),
                );
                // Drive imports that have no file yet. A worker that already
                // picked one up finds the mission deleted when it adds the file.
                await manager.softDelete(IngestionJobEntity, {
                    mission: { uuid: In(missionUuids) },
                });

                await manager.softDelete(ActionTriggerEntity, {
                    mission: { uuid: In(missionUuids) },
                });
                await manager.softRemove(missions);

                const fileCounts = new Map<string, number>();
                for (const file of files) {
                    const missionUuid = file.mission?.uuid ?? '';
                    fileCounts.set(
                        missionUuid,
                        (fileCounts.get(missionUuid) ?? 0) + 1,
                    );
                }
                await this.projectAudit.record(
                    manager,
                    ...missions.flatMap((mission) => {
                        if (!mission.project) return [];
                        const deletedFiles = fileCounts.get(mission.uuid) ?? 0;
                        return [
                            {
                                type: ProjectEventType.MISSION_DELETED,
                                project: mission.project,
                                mission,
                                actor,
                                ...(deletedFiles > 0
                                    ? { details: { files: deletedFiles } }
                                    : {}),
                            },
                        ];
                    }),
                );
            })
            .catch((error: unknown) => {
                if (
                    error instanceof QueryFailedError &&
                    RAN_INTO_ANOTHER_CHANGE.has(
                        (error.driverError as { code?: string }).code ?? '',
                    )
                ) {
                    throw new ConflictException(
                        'Files in the missions are being changed, none were deleted. Try again.',
                    );
                }
                throw error;
            });
    }

    /**
     * Locks the live files of the missions and returns their uuids. With
     * `noWait`, a file someone else holds fails the deletion instead of
     * waiting.
     */
    private async lockFilesOfMissions(
        manager: EntityManager,
        missionUuids: readonly string[],
        { noWait = false }: { noWait?: boolean } = {},
    ): Promise<string[]> {
        const rows: { uuid: string }[] = await manager.query(
            `SELECT "uuid" FROM "file_entity"
             WHERE "missionUuid" = ANY($1::uuid[]) AND "deletedAt" IS NULL
             ORDER BY "uuid"
             FOR NO KEY UPDATE${noWait ? ' NOWAIT' : ''}`,
            [missionUuids],
        );
        return rows.map((row) => row.uuid);
    }

    /**
     * A running action would keep working on a deleted mission. An action
     * counts as running while its state says so, or while its container
     * started and the worker hasn't recorded its exit: a cancellation is
     * written before the worker stops the container, so CANCELED alone
     * doesn't prove it stopped. A container is only waited for up to its
     * maximum runtime (plus a margin), when the janitor kills it, so a
     * crashed worker can't block the deletion for good.
     */
    private async assertNoRunningActions(
        manager: EntityManager,
        missions: readonly MissionEntity[],
    ): Promise<void> {
        const running: { missionUuid: string; count: string }[] = await manager
            .createQueryBuilder(ActionEntity, 'action')
            .innerJoin('action.template', 'template')
            .innerJoin('action.mission', 'actionMission')
            .select('actionMission.uuid', 'missionUuid')
            .addSelect('COUNT(*)', 'count')
            .where('actionMission.uuid IN (:...uuids)', {
                uuids: missions.map((mission) => mission.uuid),
            })
            .andWhere(
                new Brackets((query) => {
                    query
                        .where('action.state IN (:...states)', {
                            states: RUNNING_ACTION_STATES,
                        })
                        .orWhere(
                            new Brackets((container) => {
                                container
                                    .where(
                                        'action.actionContainerStartedAt IS NOT NULL',
                                    )
                                    .andWhere(
                                        'action.actionContainerExitedAt IS NULL',
                                    )
                                    .andWhere(
                                        `action.actionContainerStartedAt > NOW() - INTERVAL '1 hour' * (COALESCE(action.maxRuntimeHours, template.maxRuntime) + 1)`,
                                    );
                            }),
                        );
                }),
            )
            .groupBy('actionMission.uuid')
            .getRawMany();
        if (running.length === 0) return;

        const total = running.reduce((sum, row) => sum + Number(row.count), 0);
        const actions =
            total === 1
                ? '1 action is still running'
                : `${total.toString()} actions are still running`;
        const them = total === 1 ? 'it' : 'them';
        const where =
            missions.length === 1
                ? ''
                : ` in ${running
                      .map(
                          ({ missionUuid }) =>
                              missions.find(({ uuid }) => uuid === missionUuid)
                                  ?.name ?? missionUuid,
                      )
                      .join(', ')}`;
        throw new ConflictException(
            `${actions}${where}. Cancel ${them} or wait until ${total === 1 ? 'it finishes' : 'they finish'}.`,
        );
    }

    async updateMetadata(
        missionUUID: string,
        metadata: Record<string, string>,
    ): Promise<void> {
        const mission = await this.missionRepository.findOneOrFail({
            where: { uuid: missionUUID },
            relations: {
                metadata: {
                    metadataType: true,
                },
                project: true,
            },
        });

        if (mission.metadata === undefined)
            throw new Error('Metadata not loaded');

        // check every value first, so a bad one doesn't leave the mission
        // half updated
        await this.metadataService.validateValues(
            metadata,
            mission.project?.uuid ?? '',
        );

        await Promise.all(
            Object.entries(metadata).map(async ([metadataTypeUUID, value]) => {
                const existing = mission.metadata?.find(
                    (_metadata) =>
                        _metadata.metadataType?.uuid === metadataTypeUUID,
                );
                if (existing) {
                    return this.metadataService.updateMetadata(
                        missionUUID,
                        metadataTypeUUID,
                        value,
                    );
                }
                return this.metadataService.addMetadata(
                    missionUUID,
                    metadataTypeUUID,
                    value,
                );
            }),
        );
    }

    async download(
        missionUUID: string,
    ): Promise<{ filename: string; link: string }[]> {
        const mission = await this.missionRepository.findOneOrFail({
            where: { uuid: missionUUID },
            relations: {
                files: true,
                project: true,
            },
        });

        if (mission.files === undefined) throw new Error('Files not loaded');

        return await Promise.all(
            mission.files.map(async (f) => ({
                filename: f.filename,
                link: await this.dataStorage.getPresignedDownloadUrl(
                    f.storageUuid,
                    4 * 60 * 60,
                    {
                        contentType: OPAQUE_CONTENT_TYPE,
                        contentDisposition: contentDisposition(f.filename),
                    },
                ),
            })),
        );
    }

    async updateName(
        uuid: string,
        name: string,
        actor: UserEntity,
    ): Promise<MissionEntity> {
        const { project: ownProject } =
            await this.missionRepository.findOneOrFail({
                where: { uuid },
                relations: { project: true },
            });
        const exists = await this.missionRepository.exists({
            where: {
                name,
                uuid: Not(uuid),
                project: { uuid: ownProject?.uuid },
            },
        });
        if (exists) {
            throw new ConflictException(
                'Mission with that name already exists in the project',
            );
        }
        await this.missionRepository.manager.transaction(async (manager) => {
            const before = await manager.findOneOrFail(MissionEntity, {
                where: { uuid },
                lock: { mode: 'pessimistic_write' },
            });
            await manager.update(MissionEntity, uuid, { name });
            const project = await manager.findOne(ProjectEntity, {
                where: { missions: { uuid } },
            });
            if (before.name === name || !project) return;
            await this.projectAudit.record(manager, {
                type: ProjectEventType.MISSION_RENAMED,
                project,
                mission: { uuid, name },
                actor,
                details: { name: { before: before.name, after: name } },
            });
        });
        return this.missionRepository.findOneOrFail({
            where: { uuid },
            relations: {
                project: true,
                creator: true,
                metadata: { metadataType: true },
            },
        });
    }
}
