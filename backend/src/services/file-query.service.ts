import {
    addAccessConstraintsToFileQuery,
    addAccessConstraintsToMissionQuery,
    addAccessConstraintsToProjectQuery,
} from '@/endpoints/auth/auth-helper';
import { isAdmin } from '@/endpoints/auth/key-scope';
import { MissionGuardService } from '@/endpoints/auth/mission-guard.service';
import { fileEntityToDto, fileEntityToDtoWithTopic } from '@/serialization';
import {
    FileEventActionDto,
    FileEventApiKeyDto,
    FileEventDto,
    FileEventMissionDto,
    FileEventsDto,
    FileExistsResponseDto,
    FileQueryDto,
    FilesDto,
    FileVersionDto,
    FileWithTopicDto,
    SortOrder,
} from '@kleinkram/api-dto';
import { auditCredentialOf } from '@kleinkram/backend-common';
import { ApiKeyEntity } from '@kleinkram/backend-common/entities/auth/api-key.entity';
import { FileEventEntity } from '@kleinkram/backend-common/entities/file/file-event.entity';
import {
    isConfirmed,
    resolveFileUuid,
} from '@kleinkram/backend-common/entities/file/file-version.helpers';
import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import { resolveUploadedFileUuid } from '@kleinkram/backend-common/entities/file/upload.helpers';
import { MetadataTypeEntity } from '@kleinkram/backend-common/entities/metadata/metadata-type.entity';
import { MissionEntity } from '@kleinkram/backend-common/entities/mission/mission.entity';
import { ProjectEntity } from '@kleinkram/backend-common/entities/project/project.entity';
import { UserEntity } from '@kleinkram/backend-common/entities/user/user.entity';
import {
    DataType,
    DateField,
    FileEventType,
    FileState,
    FileType,
    HealthStatus,
} from '@kleinkram/shared';
import {
    BadRequestException,
    ForbiddenException,
    Injectable,
    NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { plainToInstance } from 'class-transformer';
import { isUUID } from 'class-validator';
import {
    Brackets,
    In,
    ObjectLiteral,
    Repository,
    SelectQueryBuilder,
} from 'typeorm';
import logger from '../logger';
import { toCalendarDate } from './metadata-values';
import {
    addFileFilters,
    addInstantRangeFilter,
    addMissionFilters,
    addProjectFilters,
    addRecordedRangeFilter,
    addSort,
    convertGlobToLikePattern,
    escapeLike,
} from './utilities';

/** Whether a file query filters by topic name, message type or pattern. */
const hasTopicFilter = (query: FileQueryDto): boolean =>
    Boolean(query.topics) ||
    Boolean(query.messageDatatypes) ||
    (query.topicPatterns?.length ?? 0) > 0;

const RECORDING_START = 'activeVersion.recordingStartDate';
const RECORDING_END = 'activeVersion.recordingEndDate';
const DURATION_SECONDS = `COALESCE("activeVersion"."recordingDurationSeconds", EXTRACT(EPOCH FROM ("activeVersion"."recordingEndDate" - "activeVersion"."recordingStartDate")))`;

/**
 * Every key is also accepted with the prefix `file.`. `date` and `file.date`
 * are what older clients sort the recording time by.
 */
const FIND_MANY_SORT_KEYS: Record<string, string> = {
    ...Object.fromEntries(
        Object.entries({
            name: 'file.filename',
            filename: 'file.filename',
            createdAt: 'file.createdAt',
            updatedAt: 'file.updatedAt',
            uploadedAt: 'activeVersion.createdAt',
            creator: 'creator.name',
            size: 'activeVersion.size',
            state: 'activeVersion.state',
            date: RECORDING_START,
            recordingStartDate: RECORDING_START,
            recordingEndDate: RECORDING_END,
            durationSeconds: DURATION_SECONDS,
        }).flatMap(([key, column]) => [
            [key, column],
            [`file.${key}`, column],
        ]),
    ),
    // eslint-disable-next-line @typescript-eslint/naming-convention
    'creator.name': 'creator.name',
    // eslint-disable-next-line @typescript-eslint/naming-convention
    'mission.name': 'mission.name',
    // eslint-disable-next-line @typescript-eslint/naming-convention
    'project.name': 'project.name',
};

/** Sort keys of columns files may have no value in. */
const NULLABLE_SORT_KEYS: ReadonlySet<string> = new Set(
    [
        'date',
        'recordingStartDate',
        'recordingEndDate',
        'durationSeconds',
    ].flatMap((key) => [key, `file.${key}`]),
);

/**
 * Converts a metadata filter value to what the metadata type's column holds,
 * or rejects it, e.g. `abc` for a NUMBER. The converted value is what goes
 * into the query: Postgres can't read every string JavaScript accepts as a
 * number or date (`0x10`, `1715600000000`), so the original must not be
 * passed on. The web UI uses typed inputs, so this only catches API and CLI
 * requests.
 */
const toMetadataFilterValue = (
    name: string,
    datatype: DataType,
    value: unknown,
): unknown => {
    const text = typeof value === 'string' ? value.trim() : value;
    const reject = (expected: string): never => {
        throw new BadRequestException(`Metadata "${name}" must be ${expected}`);
    };
    switch (datatype) {
        case DataType.NUMBER: {
            const number =
                typeof text === 'number' ||
                (typeof text === 'string' && text !== '')
                    ? Number(text)
                    : NaN;
            if (!Number.isFinite(number)) reject('a number');
            return number;
        }
        case DataType.DATE: {
            // a date, not an instant: compared with the `date` column as is
            return toCalendarDate(text) ?? reject('a date like 2024-05-13');
        }
        case DataType.BOOLEAN: {
            if (text === true || text === 'true') return true;
            if (text === false || text === 'false') return false;
            return reject('true or false');
        }
        default: {
            return value;
        }
    }
};

/**
 * Sorts by a sort key of {@link FIND_MANY_SORT_KEYS}. Files without a value
 * share the last place, newest first, and the uuid keeps the order stable
 * across pages.
 */
const addFileSort = <T extends ObjectLiteral>(
    query: SelectQueryBuilder<T>,
    sortField: string,
    order: SortOrder,
): SelectQueryBuilder<T> => {
    addSort(query, FIND_MANY_SORT_KEYS, sortField, order, NULLABLE_SORT_KEYS);
    if (NULLABLE_SORT_KEYS.has(sortField)) {
        query.addOrderBy('file.createdAt', 'DESC');
    }
    return query.addOrderBy('file.uuid', 'ASC');
};

/**
 * `startDate`/`endDate` of a file query: files whose recording overlaps the
 * range, or whose current version was uploaded, or whose first version was
 * created, in it.
 */
const addFileDateRangeFilter = <T extends ObjectLiteral>(
    query: SelectQueryBuilder<T>,
    { startDate, endDate, dateField }: FileQueryDto,
): SelectQueryBuilder<T> => {
    switch (dateField ?? DateField.RECORDED) {
        case DateField.RECORDED: {
            return addRecordedRangeFilter(
                query,
                RECORDING_START,
                RECORDING_END,
                startDate,
                endDate,
            );
        }
        case DateField.UPLOADED: {
            return addInstantRangeFilter(
                query,
                'activeVersion.createdAt',
                startDate,
                endDate,
            );
        }
        case DateField.CREATED: {
            return addInstantRangeFilter(
                query,
                'file.createdAt',
                startDate,
                endDate,
            );
        }
    }
};

@Injectable()
export class FileQueryService {
    constructor(
        @InjectRepository(FileEntity)
        private fileRepository: Repository<FileEntity>,
        @InjectRepository(MissionEntity)
        private missionRepository: Repository<MissionEntity>,
        @InjectRepository(ProjectEntity)
        private projectRepository: Repository<ProjectEntity>,
        @InjectRepository(UserEntity)
        private userRepository: Repository<UserEntity>,
        @InjectRepository(MetadataTypeEntity)
        private metadataTypeRepository: Repository<MetadataTypeEntity>,
        @InjectRepository(FileEventEntity)
        private eventRepo: Repository<FileEventEntity>,
        private readonly missionGuardService: MissionGuardService,
    ) {}

    /**
     * Normalizes the mission filter of a file query.
     *
     * A request authenticated with a mission scoped API key may only ever see
     * files of that one mission. Naming a different mission in the query is
     * rejected instead of silently widening (or narrowing) the result set, so
     * that controller and service can never disagree on what the key may see.
     *
     * @param query the (untrusted) file query of the request
     * @param apiKeyMissionUuid the mission of the API key, `undefined` for cookie authenticated users
     *
     * @returns the mission uuids to filter by and, for API keys, the mission the
     *          query has to be hard-restricted to
     *
     * @throws ForbiddenException if a mission scoped API key asks for another mission
     */
    resolveMissionScope(
        query: FileQueryDto,
        apiKeyMissionUuid?: string,
    ): { missionUuids: string[]; enforcedMissionUuid?: string } {
        const requestedMissionUuids =
            query.missionUuids ??
            (query.missionUUID ? [query.missionUUID] : []);

        if (apiKeyMissionUuid === undefined) {
            return { missionUuids: requestedMissionUuids };
        }

        const foreignMissionUuids = requestedMissionUuids.filter(
            (missionUuid) => missionUuid !== apiKeyMissionUuid,
        );

        if (foreignMissionUuids.length > 0) {
            throw new ForbiddenException(
                `API key is scoped to mission ${apiKeyMissionUuid} and cannot access ` +
                    `the following missions: ${foreignMissionUuids.join(', ')}`,
            );
        }

        return {
            missionUuids: [apiKeyMissionUuid],
            enforcedMissionUuid: apiKeyMissionUuid,
        };
    }

    async findMany(
        query: FileQueryDto,
        userUuid: string,
        apiKeyMissionUuid?: string,
    ): Promise<FilesDto> {
        const user = await this.userRepository.findOneOrFail({
            where: { uuid: userUuid },
        });

        // Start building the query to fetch *only* IDs
        let idQuery = this.fileRepository
            .createQueryBuilder('file')
            .select('file.uuid') // Select only the UUID
            .leftJoin('file.mission', 'mission')
            .leftJoin('mission.project', 'project')
            .leftJoin('file.activeVersion', 'activeVersion')
            .leftJoin('file.creator', 'creator');

        // Joining the topics multiplies every file by its topics (161k topic
        // rows on production) for the page and for the count, so only join
        // them when a filter needs them.
        if (hasTopicFilter(query)) {
            idQuery.leftJoin('activeVersion.topics', 'topic');
        }

        // ADMIN users see all, others are constrained
        if (!isAdmin(user)) {
            idQuery = addAccessConstraintsToFileQuery(idQuery, userUuid);
        }

        // Apply project filters
        const projectUuids =
            query.projectUuids ??
            (query.projectUUID ? [query.projectUUID] : []);
        if (
            projectUuids.length > 0 ||
            (query.projectPatterns && query.projectPatterns.length > 0)
        ) {
            idQuery = addProjectFilters(
                idQuery,
                this.projectRepository,
                projectUuids,
                query.projectPatterns ?? [],
                query.exactMatch === 'true',
            );
        }

        // Apply mission filters
        const { missionUuids, enforcedMissionUuid } = this.resolveMissionScope(
            query,
            apiKeyMissionUuid,
        );

        // A mission scoped API key is restricted to its own mission with a
        // separate AND constraint: mission uuids, name patterns and metadata are
        // OR-ed inside `addMissionFilters`, so a pattern would otherwise widen
        // the query beyond the mission the key is scoped to.
        if (enforcedMissionUuid !== undefined) {
            idQuery.andWhere('mission.uuid = :enforcedMissionUuid', {
                enforcedMissionUuid,
            });
        }

        if (
            missionUuids.length > 0 ||
            (query.missionPatterns && query.missionPatterns.length > 0) ||
            (query.metadata && Object.keys(query.metadata).length > 0)
        ) {
            idQuery = addMissionFilters(
                idQuery,
                this.missionRepository,
                missionUuids,
                query.missionPatterns ?? [],
                query.metadata ?? {},
            );
        }

        // Apply simple filters
        if (query.fileName) {
            logger.debug(`Filtering files by filename: ${query.fileName}`);
            const tokens = query.fileName.trim().split(/\s+/);

            if (tokens.length > 0) {
                idQuery.andWhere(
                    new Brackets((qb) => {
                        for (const [index, token] of tokens.entries()) {
                            qb.andWhere(
                                `file.filename ILIKE :fileName_${String(index)}`,
                                {
                                    [`fileName_${String(index)}`]: `%${escapeLike(token)}%`,
                                },
                            );
                        }
                    }),
                );
            }
        }

        if (
            (query.fileUuids && query.fileUuids.length > 0) ||
            (query.filePatterns && query.filePatterns.length > 0)
        ) {
            idQuery = addFileFilters(
                idQuery,
                this.fileRepository,
                query.fileUuids ?? [],
                query.filePatterns ?? [],
            );
        }

        const fileExtensions = query.fileExtensions;
        if (fileExtensions && fileExtensions.length > 0) {
            idQuery.andWhere(
                new Brackets((qb) => {
                    for (const [index, extension] of fileExtensions.entries()) {
                        qb.orWhere(`file.filename LIKE :ext_${String(index)}`, {
                            [`ext_${String(index)}`]: `%${extension}`,
                        });
                    }
                }),
            );
        }

        idQuery = addFileDateRangeFilter(idQuery, query);

        // Apply complex filters via helper methods
        this._applyFileTypeFilter(idQuery, query.fileTypes);
        this._applyTopicFilter(idQuery, query.topics, query.matchAllTopics);
        this._applyMessageDatatypeFilter(idQuery, query.messageDatatypes);

        const topicPatterns = query.topicPatterns;
        if (topicPatterns && topicPatterns.length > 0) {
            idQuery.andWhere(
                new Brackets((qb) => {
                    for (const [index, pat] of topicPatterns.entries()) {
                        qb.orWhere(
                            `topic.name ILIKE :topicPat_${String(index)}`,
                            {
                                [`topicPat_${String(index)}`]:
                                    convertGlobToLikePattern(pat),
                            },
                        );
                    }
                }),
            );
        }

        if (query.health) {
            logger.debug(`Filtering files by health: ${query.health}`);
            switch (query.health) {
                case HealthStatus.HEALTHY: {
                    idQuery.andWhere(
                        'activeVersion.state IN (:...healthyStates)',
                        {
                            healthyStates: [FileState.OK, FileState.FOUND],
                        },
                    );
                    break;
                }
                case HealthStatus.UNHEALTHY: {
                    idQuery.andWhere(
                        'activeVersion.state IN (:...unhealthyStates)',
                        {
                            unhealthyStates: [
                                FileState.ERROR,
                                FileState.CONVERSION_ERROR,
                                FileState.LOST,
                                FileState.CORRUPTED,
                            ],
                        },
                    );
                    break;
                }
                case HealthStatus.UPLOADING: {
                    idQuery.andWhere('activeVersion.state = :uploadingState', {
                        uploadingState: FileState.UPLOADING,
                    });
                    break;
                }
            }
        }

        if (query.includeStates && query.includeStates.length > 0) {
            idQuery.andWhere('activeVersion.state IN (:...includeStates)', {
                includeStates: query.includeStates,
            });
        }

        if (query.excludeStates && query.excludeStates.length > 0) {
            idQuery.andWhere('activeVersion.state NOT IN (:...excludeStates)', {
                excludeStates: query.excludeStates,
            });
        }

        const categoryUUIDs = query.categories
            ? query.categories.split(',')
            : [];
        if (categoryUUIDs.length > 0) {
            logger.debug(
                `Filtering files by categories: ${query.categories ?? ''}`,
            );
            idQuery
                .innerJoin('file.categories', 'category')
                .andWhere('category.uuid IN (:...categoryUUIDs)', {
                    categoryUUIDs,
                });
        }
        const categoryPatterns = query.categoryPatterns;
        if (categoryPatterns && categoryPatterns.length > 0) {
            if (categoryUUIDs.length === 0) {
                idQuery.innerJoin('file.categories', 'category');
            }
            idQuery.andWhere(
                new Brackets((qb) => {
                    for (const [index, pat] of categoryPatterns.entries()) {
                        qb.orWhere(
                            `category.name ILIKE :catPat_${String(index)}`,
                            {
                                [`catPat_${String(index)}`]:
                                    convertGlobToLikePattern(pat),
                            },
                        );
                    }
                }),
            );
        }

        // `tags` is a deprecated alias kept for old clients; the canonical
        // field wins when both are given. The filter is async, so it must be
        // awaited.
        const metadataByTypeUuid = query.metadataByTypeUuid ?? query.tags;
        if (metadataByTypeUuid && Object.keys(metadataByTypeUuid).length > 0) {
            await this._applyMetadataFilter(idQuery, metadataByTypeUuid);
        }

        // Group by file.uuid to deduplicate results from joins
        // and allow 'HAVING' clauses for topics and metadata
        idQuery.groupBy('file.uuid');

        // The HAVING clauses filter the group of each file, so the total
        // counts the groups of the id query rather than the files it joins.
        const countQuery = this.fileRepository.manager
            .createQueryBuilder()
            .select('COUNT(*)', 'count')
            .from(`(${idQuery.getQuery()})`, 'ids')
            .setParameters(idQuery.getParameters());

        const sortField = query.sort ?? query.sortBy ?? 'createdAt';
        let order = query.sortOrder;
        if (query.sortDirection) {
            order =
                query.sortDirection === 'DESC' ? SortOrder.DESC : SortOrder.ASC;
        }

        idQuery = addFileSort(idQuery, sortField, order);

        // The id query groups by file.uuid, which only makes the file's own
        // columns available to ORDER BY. Sorting by a joined relation therefore
        // has to add it to the GROUP BY; all of the joined relations used for
        // sorting are many-to-one, so this does not change the number of
        // groups (and thus neither the page nor the count). The primary key of
        // the version makes all of its columns available.
        // `addSort` already rejected anything that is not a known sort key
        const sortColumn = FIND_MANY_SORT_KEYS[sortField];
        if (sortColumn.includes('activeVersion')) {
            idQuery.addGroupBy('activeVersion.uuid');
        } else if (!sortColumn.startsWith('file.')) {
            idQuery.addGroupBy(sortColumn);
        }

        const take = query.take;
        const skip = query.skip;
        idQuery.offset(skip).limit(take);

        const [fileIdObjects, countRow] = await Promise.all([
            idQuery.getMany(),
            countQuery.getRawOne<{ count: string }>(),
        ]);
        const count = Number(countRow?.count ?? 0);

        if (fileIdObjects.length === 0) {
            logger.silly('No files found');
            return {
                count,
                data: [],
                take,
                skip,
            };
        }

        const fileIds = fileIdObjects.map((file) => file.uuid);

        // It must re-apply joins (for selection) and sorting.
        let filesQuery = this.fileRepository
            .createQueryBuilder('file')
            .leftJoinAndSelect('file.mission', 'mission')
            .leftJoinAndSelect('mission.project', 'project')
            .leftJoinAndSelect('file.activeVersion', 'activeVersion')
            .leftJoinAndSelect('file.creator', 'creator')
            .leftJoinAndSelect('file.categories', 'category')
            .where('file.uuid IN (:...fileIds)', { fileIds });

        filesQuery = addFileSort(filesQuery, sortField, order);

        const files = await filesQuery.getMany();

        return {
            count,
            data: files.map((element) => fileEntityToDto(element)),
            take,
            skip,
        };
    }

    async findOne(uuid: string): Promise<FileWithTopicDto> {
        const file = await this.fileRepository.findOneOrFail({
            where: {
                uuid: await resolveFileUuid(this.fileRepository.manager, uuid),
            },
            // keeps the topics of a file, its parent and derived files at one row each
            relationLoadStrategy: 'query',
            relations: {
                mission: {
                    project: true,
                },

                activeVersion: {
                    topics: true,
                },
                versions: { author: true },
                creator: true,
                categories: true,

                parent: {
                    activeVersion: {
                        topics: true,
                    },
                },

                derivedFiles: {
                    activeVersion: {
                        topics: true,
                    },
                },
            },
        });

        const pending = file.versions?.find(
            ({ state }) => state === FileState.UPLOADING,
        );
        // Newest first. One that is still uploading is not a version of the
        // file yet.
        file.versions = (file.versions ?? []).filter(
            (version) =>
                version.uuid === file.activeVersionUuid || isConfirmed(version),
        );
        file.versions.sort((a, b) => b.versionNumber - a.versionNumber);

        const dto = fileEntityToDtoWithTopic(file);
        dto.pendingVersion = pending
            ? plainToInstance(FileVersionDto, pending, {
                  excludeExtraneousValues: true,
              })
            : null;
        return dto;
    }

    async findOneByName(
        missionUUID: string,
        name: string,
    ): Promise<FileEntity | null> {
        return this.fileRepository.findOne({
            where: { mission: { uuid: missionUUID }, filename: name },
            relations: {
                creator: true,
            },
        });
    }

    async exists(fileUUID: string): Promise<FileExistsResponseDto> {
        return {
            exists: await this.fileRepository.exists({
                where: {
                    uuid: await resolveUploadedFileUuid(
                        this.fileRepository.manager,
                        fileUUID,
                    ),
                },
            }),
            uuid: fileUUID,
        };
    }

    async checkResourceAccess(
        projectUuids: string[],
        missionUuids: string[],
        userUuid: string,
    ): Promise<void> {
        // Verify Projects
        if (projectUuids.length > 0) {
            const uniqueProjectUuids = [...new Set(projectUuids)];

            let query = this.projectRepository.createQueryBuilder('project');

            // Filter by the specific requested IDs
            query.where('project.uuid IN (:...uuids)', {
                uuids: uniqueProjectUuids,
            });

            // Apply standard security constraints (Admins see all; Users see their own)
            query = addAccessConstraintsToProjectQuery(query, userUuid);

            // Fetch allowed IDs
            const foundProjects = await query.select('project.uuid').getMany();
            const foundUuids = new Set(foundProjects.map((p) => p.uuid));

            // Calculate missing
            let missing = uniqueProjectUuids.filter(
                (id) => !foundUuids.has(id),
            );

            if (missing.length > 0) {
                const shown = await this.projectUuidsShownThroughMissions(
                    missing,
                    [],
                    userUuid,
                );
                missing = missing.filter((id) => !shown.has(id));
            }

            if (missing.length > 0) {
                throw new NotFoundException(
                    `The following Project UUIDs do not exist or you do not have access: ${missing.join(', ')}`,
                );
            }
        }

        // Verify Missions
        if (missionUuids.length > 0) {
            const uniqueMissionUuids = [...new Set(missionUuids)];

            let query = this.missionRepository
                .createQueryBuilder('mission')
                .select('mission.uuid')
                .leftJoin('mission.project', 'project');

            // Filter by the specific requested IDs
            query.where('mission.uuid IN (:...uuids)', {
                uuids: uniqueMissionUuids,
            });

            // Apply standard security constraints
            query = addAccessConstraintsToMissionQuery(query, userUuid);

            // Fetch allowed IDs
            const foundMissions = await query.select('mission.uuid').getMany();
            const foundUuids = new Set(foundMissions.map((m) => m.uuid));

            // Calculate missing
            const missing = uniqueMissionUuids.filter(
                (id) => !foundUuids.has(id),
            );

            if (missing.length > 0) {
                throw new NotFoundException(
                    `The following Mission UUIDs do not exist or you do not have access: ${missing.join(', ')}`,
                );
            }
        }
    }

    /**
     * The projects that a mission shared with the user, but not the whole
     * project, makes visible: the file listing shows the files of such a
     * mission, so the project counts as accessible here too.
     */
    private async projectUuidsShownThroughMissions(
        projectUuids: string[],
        projectPatterns: string[],
        userUuid: string,
        exactMatch = false,
    ): Promise<Set<string>> {
        let query = this.missionRepository
            .createQueryBuilder('mission')
            .leftJoin('mission.project', 'project');
        query = addAccessConstraintsToMissionQuery(query, userUuid);
        query = addProjectFilters(
            query,
            this.projectRepository,
            projectUuids,
            projectPatterns,
            exactMatch,
        );

        const rows = await query
            .select('project.uuid', 'uuid')
            .distinct(true)
            .getRawMany<{ uuid: string }>();
        return new Set(rows.map((row) => row.uuid));
    }

    async checkResourceAccessByName(
        projectNamePatterns: string[],
        missionNamePatterns: string[],
        userUuid: string,
        exactMatch = false,
    ): Promise<void> {
        logger.debug(
            // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
            `Checking resource access by name for user ${userUuid}. Projects: ${projectNamePatterns}, Missions: ${missionNamePatterns}, Exact: ${exactMatch}`,
        );

        // We use addProjectFilters which supports exactMatch natively
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        if (projectNamePatterns && projectNamePatterns.length > 0) {
            const missingPatterns: string[] = [];

            for (const pattern of projectNamePatterns) {
                let query =
                    this.projectRepository.createQueryBuilder('project');

                query = addAccessConstraintsToProjectQuery(query, userUuid);
                query = addProjectFilters(
                    query,
                    this.projectRepository,
                    [],
                    [pattern],
                    exactMatch,
                );

                const count = await query.getCount();
                if (count > 0) continue;

                const shown = await this.projectUuidsShownThroughMissions(
                    [],
                    [pattern],
                    userUuid,
                    exactMatch,
                );
                if (shown.size === 0) {
                    missingPatterns.push(pattern);
                }
            }

            if (missingPatterns.length > 0) {
                throw new NotFoundException(
                    `The following Project patterns matched no accessible resources: ${missingPatterns.join(', ')}`,
                );
            }
        }

        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        if (missionNamePatterns && missionNamePatterns.length > 0) {
            const missingPatterns: string[] = [];

            for (const pattern of missionNamePatterns) {
                let query = this.missionRepository
                    .createQueryBuilder('mission')
                    .leftJoin('mission.project', 'project');

                query = addAccessConstraintsToMissionQuery(query, userUuid);

                if (exactMatch) {
                    query.andWhere('LOWER(mission.name) = LOWER(:pattern)', {
                        pattern,
                    });
                } else {
                    const likePattern = convertGlobToLikePattern(pattern);
                    // Use standard wildcard match (case-insensitive)
                    query.andWhere('LOWER(mission.name) LIKE :pattern', {
                        pattern: `%${likePattern.toLowerCase()}%`,
                    });
                }

                const count = await query.getCount();
                if (count === 0) {
                    missingPatterns.push(pattern);
                }
            }

            if (missingPatterns.length > 0) {
                throw new NotFoundException(
                    `The following Mission patterns matched no accessible resources: ${missingPatterns.join(', ')}`,
                );
            }
        }
    }

    /**
     * The missions that events refer to by uuid. Whoever reads a file does not
     * have to have access to the missions it was in before, so the ones out of
     * reach are left out.
     */
    private async findEventMissions(
        events: FileEventEntity[],
        user: UserEntity,
        apiKey?: ApiKeyEntity,
    ): Promise<Map<string, FileEventMissionDto>> {
        const uuids = new Set(
            events
                .flatMap(({ details }) => [
                    details.fromMission as unknown,
                    details.toMission as unknown,
                ])
                .filter(
                    (uuid): uuid is string =>
                        typeof uuid === 'string' && isUUID(uuid),
                ),
        );
        const result = new Map<string, FileEventMissionDto>();
        for (const uuid of uuids) {
            const mission = await this.missionRepository.findOne({
                where: { uuid },
                relations: { project: true },
            });
            if (!mission) {
                result.set(uuid, { missionName: null, projectName: null });
                continue;
            }
            const readable = apiKey
                ? apiKey.mission.uuid === uuid
                : await this.missionGuardService.canAccessMission(user, uuid);
            if (readable) {
                result.set(uuid, {
                    missionName: mission.name,
                    projectName: mission.project?.name ?? null,
                });
            }
        }
        return result;
    }

    /** The events of a file, newest first; `count` is the number of all of them. */
    async getFileEvents(
        fileUuid: string,
        user: UserEntity,
        skip: number,
        take: number,
        apiKey?: ApiKeyEntity,
    ): Promise<FileEventsDto> {
        const [events, count] = await this.eventRepo.findAndCount({
            where: {
                file: { uuid: fileUuid },
            },
            relations: {
                actor: true,
                apiKey: true,

                action: {
                    template: true,
                    creator: true,
                },
            },
            // the uuid breaks ties, so pages neither repeat nor skip an event
            order: { createdAt: 'DESC', uuid: 'DESC' },
            // a revoked key still names the events it caused
            withDeleted: true,
            skip,
            take,
        });

        const missions = await this.findEventMissions(events, user, apiKey);
        const missionOf = (uuid: unknown): FileEventMissionDto | undefined =>
            typeof uuid === 'string' ? missions.get(uuid) : undefined;

        return {
            count,
            data:
                // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
                events.map((event) => ({
                    uuid: event.uuid,
                    type: event.type,
                    createdAt: event.createdAt,
                    details: event.details,
                    fromMission: missionOf(event.details.fromMission),
                    toMission: missionOf(event.details.toMission),
                    apiKey: apiKeyOf(event),
                    credential: auditCredentialOf(event),
                    ...originVisibleTo(event, user, apiKey),
                    actor: event.actor
                        ? {
                              uuid: event.actor.uuid,
                              name: event.actor.name,
                              avatarUrl: null,
                              email: null,
                          }
                        : undefined,
                    action: event.action
                        ? {
                              uuid: event.action.uuid,

                              name: event.action.template?.name,

                              creator: event.action.creator
                                  ? {
                                        uuid: event.action.creator.uuid,

                                        name: event.action.creator.name,
                                        avatarUrl: null,
                                        email: null,
                                    }
                                  : undefined,
                          }
                        : deletedActionOf(event),
                })) ?? [],
        };
    }

    /** The file events caused with one personal API key, newest first. */
    async getApiKeyFileEvents(
        apiKeyUuid: string,
        skip: number,
        take: number,
    ): Promise<FileEventsDto> {
        const [events, count] = await this.eventRepo.findAndCount({
            where: { apiKey: { uuid: apiKeyUuid } },
            relations: {
                actor: true,
                apiKey: true,
                file: { mission: { project: true } },
            },
            order: { createdAt: 'DESC' },
            withDeleted: true,
            skip,
            take,
        });

        return {
            count,
            data: events.map((event) => ({
                uuid: event.uuid,
                type: event.type,
                createdAt: event.createdAt,
                details: event.details,
                apiKey: apiKeyOf(event),
                credential: auditCredentialOf(event),
                actor: event.actor
                    ? {
                          uuid: event.actor.uuid,
                          name: event.actor.name,
                          avatarUrl: null,
                          email: null,
                      }
                    : undefined,
                file: event.file
                    ? {
                          uuid: event.file.uuid,
                          filename: event.file.filename,
                          missionUuid: event.file.mission?.uuid ?? '',
                          missionName: event.file.mission?.name ?? '',
                          projectUuid: event.file.mission?.project?.uuid ?? '',
                          projectName: event.file.mission?.project?.name ?? '',
                      }
                    : undefined,
            })),
        };
    }

    async getActionFileEvents(actionUuid: string): Promise<FileEventsDto> {
        const events = await this.eventRepo.find({
            where: {
                action: { uuid: actionUuid },
            },
            relations: {
                actor: true,

                action: {
                    template: true,
                },

                file: {
                    mission: {
                        project: true,
                    },
                },
            },
            order: { createdAt: 'DESC' },
        });

        return {
            count: events.length,
            data:
                // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
                events.map((event) => ({
                    uuid: event.uuid,
                    credential: auditCredentialOf(event),
                    type: event.type,
                    createdAt: event.createdAt,
                    details: event.details,
                    actor: event.actor
                        ? {
                              uuid: event.actor.uuid,
                              name: event.actor.name,
                              avatarUrl: null,
                              email: null,
                          }
                        : undefined,
                    action: event.action
                        ? {
                              uuid: event.action.uuid,

                              name: event.action.template?.name,
                          }
                        : undefined,
                    file: event.file
                        ? {
                              uuid: event.file.uuid,
                              filename: event.file.filename,
                              missionUuid: event.file.mission?.uuid ?? '',
                              missionName: event.file.mission?.name ?? '',
                              projectUuid:
                                  event.file.mission?.project?.uuid ?? '',
                              projectName:
                                  event.file.mission?.project?.name ?? '',
                          }
                        : undefined,
                })) ?? [],
        };
    }

    private _applyFileTypeFilter(
        query: SelectQueryBuilder<FileEntity>,
        fileTypes: string | undefined,
    ): void {
        if (!fileTypes) {
            return;
        }

        const requestedTypes = fileTypes.split(',');
        const requestedTypesUpper = requestedTypes.map((t) => t.toUpperCase());

        // If 'ALL' is requested, do nothing (apply no filter)
        if (requestedTypesUpper.includes(FileType.ALL)) {
            return;
        }

        // Build a lookup map of valid enum values (e.g., "mcap" -> "MCAP")
        const validTypesLookup = new Map<string, string>();
        for (const type of Object.values(FileType).filter(
            (_type) => _type !== FileType.ALL,
        )) {
            validTypesLookup.set(type.toLowerCase(), type);
        }
        // Manually add 'yml' to map to YAML since we merged them
        validTypesLookup.set('yml', FileType.YAML);

        // Map requested types to their valid, cased enum values and deduplicate
        const typesToFilter = [
            ...new Set(
                requestedTypes
                    .map((requestType) =>
                        validTypesLookup.get(requestType.toLowerCase()),
                    )
                    .filter((type): type is string => !!type), // Filter out undefined
            ),
        ];

        if (typesToFilter.length > 0) {
            logger.debug(
                `Filtering files by types: ${typesToFilter.join(',')}`,
            );
            query.andWhere('activeVersion.type IN (:...fileTypes)', {
                fileTypes: typesToFilter,
            });
        } else {
            // No valid types were provided (e.g., "garbage,foo")
            logger.warn(`No valid file types found in filter: ${fileTypes}`);

            query.andWhere('1 = 0'); // Force query to return no results
        }
    }

    private _applyTopicFilter(
        query: SelectQueryBuilder<FileEntity>,
        topics: string | undefined,
        matchAllTopics: boolean | undefined,
    ): void {
        if (!topics) {
            return;
        }

        const splitTopics = topics.split(',').filter((t) => t.length > 0);
        if (splitTopics.length === 0) {
            return;
        }

        // Filter files that have *at least one* of the topics
        query.andWhere('topic.name IN (:...splitTopics)', {
            splitTopics,
        });

        // If 'matchAllTopics' is true, add a HAVING clause
        // to ensure the file has *all* requested topics.
        if (matchAllTopics) {
            query.andHaving('COUNT(DISTINCT topic.name) = :topicCount', {
                topicCount: splitTopics.length,
            });
        }
    }

    private _applyMessageDatatypeFilter(
        query: SelectQueryBuilder<FileEntity>,
        messageDatatype: string | undefined,
    ): void {
        if (!messageDatatype) {
            return;
        }

        const splitMessageDatatype = messageDatatype
            .split(',')
            .filter((t) => t.length > 0);
        if (splitMessageDatatype.length === 0) {
            return;
        }

        // Filter files that have *at least one* of the message datatypes
        query.andWhere('topic.type IN (:...splitMessageDatatype)', {
            splitMessageDatatype,
        });
    }

    private async _applyMetadataFilter(
        query: SelectQueryBuilder<FileEntity>,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        metadataByTypeUuid: Record<string, any>,
    ): Promise<void> {
        const metadataTypeUUIDs = Object.keys(metadataByTypeUuid);
        if (metadataTypeUUIDs.length === 0) {
            return;
        }

        const metadataTypes = await this.metadataTypeRepository.find({
            where: { uuid: In(metadataTypeUUIDs) },
        });
        const metadataTypeMap = new Map(metadataTypes.map((t) => [t.uuid, t]));

        // Add the necessary joins for metadata filtering
        query
            .leftJoin('mission.metadata', 'metadata')
            .leftJoin('metadata.metadataType', 'metadataType');

        // Projects own their fields, so one name (e.g. `robot`) is one
        // metadata type per project, possibly with different datatypes. The
        // client sends all of them; each is compared in its own datatype. A
        // copy whose datatype can't hold the value (`ANYmal` for a NUMBER)
        // simply can't match; only when no copy can is the filter invalid.
        const metadataWhereClauses: string[] = [];
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const metadataParameters: Record<string, any> = {};
        const matchableNames = new Set<string>();
        const rejectedNames = new Map<string, string>();
        let clauseCount = 0;

        for (const uuid of metadataTypeUUIDs) {
            const metadataType = metadataTypeMap.get(uuid);
            if (!metadataType) {
                logger.warn(`Invalid metadata type UUID in filter: ${uuid}`);
                continue;
            }
            const nameKey = metadataType.name.toLowerCase();

            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
            const value = metadataByTypeUuid[uuid];
            let converted: unknown;
            try {
                converted = toMetadataFilterValue(
                    metadataType.name,
                    metadataType.datatype,
                    value,
                );
            } catch (error) {
                if (!(error instanceof BadRequestException)) throw error;
                rejectedNames.set(nameKey, error.message);
                continue;
            }
            const [column, processedValue] = this._getMetadataColumnAndValue(
                metadataType.datatype,
                converted,
            );

            if (!column) {
                logger.warn(`Unknown data type for metadata type ${uuid}`);
                continue;
            }

            const uuidParameter = `metadataType${String(clauseCount)}`;
            const valueParameter = `metadataValue${String(clauseCount)}`;

            // (metadataType.uuid = :uuid AND metadata.VALUE_COLUMN = :value)
            metadataWhereClauses.push(
                `(metadataType.uuid = :${uuidParameter} AND metadata.${column} = :${valueParameter})`,
            );
            metadataParameters[uuidParameter] = uuid;
            metadataParameters[valueParameter] = processedValue;

            clauseCount++;
            matchableNames.add(nameKey);
        }

        // a name no copy of which can hold the value: tell the user why
        for (const [nameKey, message] of rejectedNames) {
            if (!matchableNames.has(nameKey)) {
                throw new BadRequestException(message);
            }
        }

        if (clauseCount === 0) {
            // All provided metadata filters were invalid
            query.andWhere('1 = 0'); // Return no results
            return;
        }

        query.andWhere(
            new Brackets((qb) => {
                for (const clause of metadataWhereClauses) qb.orWhere(clause);
            }),
            metadataParameters,
        );

        // every filtered name must match, whatever its spelling per project
        query.andHaving(
            'COUNT(DISTINCT lower(metadataType.name)) = :metadataTypeCount',
            { metadataTypeCount: matchableNames.size },
        );
    }

    private _getMetadataColumnAndValue<T>(
        dataType: DataType,
        value: T,
    ): [string | null, T | undefined] {
        switch (dataType) {
            case DataType.BOOLEAN: {
                return ['BOOLEAN', value];
            }
            case DataType.DATE: {
                return ['DATE', value];
            }
            case DataType.LOCATION: {
                return ['LOCATION', value];
            }
            case DataType.NUMBER: {
                return ['NUMBER', value];
            }
            case DataType.STRING:
            case DataType.LINK: {
                return ['STRING', value];
            }
            default: {
                return [null, undefined];
            }
        }
    }
}

/**
 * The client address and user agent are personal data of the actor, so only
 * admins and the actor themselves see them. A download through a link has no
 * actor; the user who shared the link sees who used it. An action reads with
 * the key of the user who launched it but runs code that user may not have
 * written, so it sees neither.
 */
const originVisibleTo = (
    event: FileEventEntity,
    viewer: UserEntity,
    actionKey: ApiKeyEntity | undefined,
): Pick<FileEventDto, 'ipAddress' | 'userAgent'> =>
    actionKey === undefined &&
    (isAdmin(viewer) ||
        event.actor?.uuid === viewer.uuid ||
        (event.type === FileEventType.DOWNLOAD_LINK_USED &&
            event.details.linkCreatedBy === viewer.uuid))
        ? { ipAddress: event.ipAddress, userAgent: event.userAgent }
        : {};

const deletedActionOf = (
    event: FileEventEntity,
): FileEventActionDto | undefined =>
    event.actionName === null
        ? undefined
        : { uuid: null, name: event.actionName };

const apiKeyOf = (event: FileEventEntity): FileEventApiKeyDto | undefined =>
    event.apiKey
        ? {
              name: event.apiKey.name ?? '',
              displayHint: event.apiKey.displayHint,
          }
        : undefined;
