import { addAccessConstraintsToProjectQuery } from '@/endpoints/auth/auth-helper';
import { metadataTypeEntityToDto } from '@/serialization';
import {
    CreateMetadataTypeDto,
    DeleteMetadataDto,
    MetadataFieldsDto,
    MetadataTypeDto,
    MetadataTypesDto,
    UpdateMetadataTypeDto,
    UpdateMissionMetadataDto,
} from '@kleinkram/api-dto';
import { MetadataTypeEntity } from '@kleinkram/backend-common/entities/metadata/metadata-type.entity';
import { MetadataEntity } from '@kleinkram/backend-common/entities/metadata/metadata.entity';
import { MissionEntity } from '@kleinkram/backend-common/entities/mission/mission.entity';
import { ProjectEntity } from '@kleinkram/backend-common/entities/project/project.entity';
import { DataType } from '@kleinkram/shared';
import { getMetadataValueError } from '@kleinkram/validation';
import {
    BadRequestException,
    ConflictException,
    Injectable,
    NotFoundException,
    UnprocessableEntityException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
    DataSource,
    In,
    QueryFailedError,
    Repository,
    SelectQueryBuilder,
} from 'typeorm';
import {
    isEmptyMetadataValue,
    MetadataValueColumns,
    parseMetadataValue,
} from './metadata-values';

/**
 * The value columns for a client value, or 422 with what the value should
 * look like.
 */
const parseOrReject = (
    name: string,
    datatype: DataType,
    value: unknown,
): Partial<MetadataValueColumns> => {
    const parsed = parseMetadataValue(name, datatype, value);
    if (!parsed.ok) throw new UnprocessableEntityException(parsed.error);
    return parsed.columns;
};

/** One invalid metadata value in a 422 response */
interface MetadataValueError {
    /** uuid of the metadata type */
    field: string;
    name: string;
    error: string;
}

@Injectable()
export class MetadataService {
    constructor(
        @InjectRepository(MetadataEntity)
        private metadataRepository: Repository<MetadataEntity>,
        @InjectRepository(MetadataTypeEntity)
        private metadataTypeRepository: Repository<MetadataTypeEntity>,
        @InjectRepository(MissionEntity)
        private missionRepository: Repository<MissionEntity>,
        @InjectRepository(ProjectEntity)
        private projectRepository: Repository<ProjectEntity>,
        private readonly dataSource: DataSource,
    ) {}

    /** The project's metadata fields, sorted by name. */
    async listProjectMetadataTypes(
        projectUUID: string,
    ): Promise<MetadataTypeDto[]> {
        const metadataTypes = await this.metadataTypeRepository.find({
            where: { project: { uuid: projectUUID } },
            relations: { project: true },
            order: { name: 'ASC' },
        });
        return metadataTypes.map((type) => metadataTypeEntityToDto(type));
    }

    /**
     * Creates a metadata field in a project. Names are unique per project,
     * ignoring case (#1395): `Robot` and `robot` are the same field.
     */
    async createMetadataType(
        projectUUID: string,
        body: CreateMetadataTypeDto,
    ): Promise<MetadataTypeDto> {
        const project = await this.projectRepository.findOneOrFail({
            where: { uuid: projectUUID },
        });
        const name = body.name.trim();
        await this.assertNameIsFree(projectUUID, name);
        const saved = await this.saveUnique(
            this.metadataTypeRepository.create({
                name,
                datatype: body.type,
                description: body.description,
                required: body.required ?? false,
                project,
            }),
            name,
        );
        return metadataTypeEntityToDto(saved);
    }

    /**
     * Renames a field, changes its description or whether it is required.
     * The datatype can only change while no mission has a value for it, as
     * the stored values would otherwise no longer match.
     */
    async updateMetadataType(
        projectUUID: string,
        metadataTypeUUID: string,
        body: UpdateMetadataTypeDto,
    ): Promise<MetadataTypeDto> {
        const metadataType = await this.findProjectMetadataType(
            projectUUID,
            metadataTypeUUID,
        );
        if (body.name !== undefined) {
            const name = body.name.trim();
            if (name.toLowerCase() !== metadataType.name.toLowerCase()) {
                await this.assertNameIsFree(projectUUID, name);
            }
            metadataType.name = name;
        }
        if (body.type !== undefined && body.type !== metadataType.datatype) {
            const valueCount = await this.metadataRepository.count({
                where: { metadataType: { uuid: metadataType.uuid } },
            });
            if (valueCount > 0) {
                throw new ConflictException(
                    `Can't change the type of "${metadataType.name}": ` +
                        `${String(valueCount)} mission(s) have a value for it.`,
                );
            }
            metadataType.datatype = body.type;
        }
        if (body.description !== undefined) {
            metadataType.description = body.description;
        }
        if (body.required !== undefined) metadataType.required = body.required;
        const saved = await this.saveUnique(metadataType, metadataType.name);
        return metadataTypeEntityToDto(saved);
    }

    /**
     * Deletes a field. A field that missions still use is kept unless
     * `force` is set, which deletes their values too.
     */
    async deleteMetadataType(
        projectUUID: string,
        metadataTypeUUID: string,
        force: boolean,
    ): Promise<void> {
        const metadataType = await this.findProjectMetadataType(
            projectUUID,
            metadataTypeUUID,
        );
        const valueCount = await this.metadataRepository.count({
            where: { metadataType: { uuid: metadataType.uuid } },
        });
        if (valueCount > 0 && !force) {
            throw new ConflictException(
                `"${metadataType.name}" is set on ${String(valueCount)} ` +
                    'mission(s). Delete with force=true to remove the values too.',
            );
        }
        await this.dataSource.transaction(async (manager) => {
            await manager.delete(MetadataEntity, {
                metadataType: { uuid: metadataType.uuid },
            });
            await manager.delete(MetadataTypeEntity, {
                uuid: metadataType.uuid,
            });
        });
    }

    /**
     * Copies the fields of another project into this one. Names that already
     * exist here are skipped, whatever their type.
     */
    async copyMetadataTypes(
        projectUUID: string,
        sourceProjectUUID: string,
    ): Promise<MetadataTypeDto[]> {
        const project = await this.projectRepository.findOneOrFail({
            where: { uuid: projectUUID },
            relations: { metadataTypes: true },
        });
        const taken = new Set(
            (project.metadataTypes ?? []).map((type) =>
                type.name.toLowerCase(),
            ),
        );
        const source = await this.metadataTypeRepository.find({
            where: { project: { uuid: sourceProjectUUID } },
            order: { name: 'ASC' },
        });
        const copies = source
            .filter((type) => !taken.has(type.name.toLowerCase()))
            .map((type) =>
                this.metadataTypeRepository.create({
                    name: type.name,
                    datatype: type.datatype,
                    description: type.description,
                    required: type.required,
                    project,
                }),
            );
        const saved = await this.metadataTypeRepository.save(copies);
        return saved.map((type) => metadataTypeEntityToDto(type));
    }

    /**
     * Sets which of the project's fields are required: the given ones are,
     * all others aren't. Uuids of other projects' fields are rejected.
     */
    async setRequiredMetadataTypes(
        projectUUID: string,
        metadataTypeUUIDs: string[],
    ): Promise<void> {
        const wanted = new Set(metadataTypeUUIDs.map((u) => u.toLowerCase()));
        const metadataTypes = await this.metadataTypeRepository.find({
            where: { project: { uuid: projectUUID } },
        });
        const own = new Set(metadataTypes.map((type) => type.uuid));
        // eslint-disable-next-line unicorn/prefer-set-methods -- not in this target
        const foreign = [...wanted].filter((uuid) => !own.has(uuid));
        if (foreign.length > 0) {
            throw new BadRequestException(
                `Not a metadata field of this project: ${foreign.join(', ')}`,
            );
        }
        for (const type of metadataTypes) type.required = wanted.has(type.uuid);
        await this.metadataTypeRepository.save(metadataTypes);
    }

    /** Marks one field as required or optional (see `setRequired…`). */
    async setRequired(
        projectUUID: string,
        metadataTypeUUID: string,
        required: boolean,
    ): Promise<void> {
        const metadataType = await this.findProjectMetadataType(
            projectUUID,
            metadataTypeUUID,
        );
        metadataType.required = required;
        await this.metadataTypeRepository.save(metadataType);
    }

    private async findProjectMetadataType(
        projectUUID: string,
        metadataTypeUUID: string,
    ): Promise<MetadataTypeEntity> {
        const metadataType = await this.metadataTypeRepository.findOne({
            where: {
                uuid: metadataTypeUUID,
                project: { uuid: projectUUID },
            },
            relations: { project: true },
        });
        if (!metadataType) {
            throw new NotFoundException(
                'Metadata field not found in this project',
            );
        }
        return metadataType;
    }

    private async assertNameIsFree(
        projectUUID: string,
        name: string,
    ): Promise<void> {
        const existing = await this.metadataTypeRepository
            .createQueryBuilder('metadataType')
            .where('metadataType.projectUuid = :projectUUID', { projectUUID })
            .andWhere('lower(metadataType.name) = lower(:name)', { name })
            .getOne();
        if (existing) {
            throw new ConflictException(
                `This project already has a metadata field "${existing.name}" ` +
                    `(${existing.datatype}). Names are unique per project, ` +
                    'regardless of type and case.',
            );
        }
    }

    /** Saves, turning a race on the unique name index into a 409. */
    private async saveUnique(
        metadataType: MetadataTypeEntity,
        name: string,
    ): Promise<MetadataTypeEntity> {
        try {
            return await this.metadataTypeRepository.save(metadataType);
        } catch (error) {
            if (
                error instanceof QueryFailedError &&
                // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
                error.driverError?.code === '23505'
            ) {
                throw new ConflictException(
                    `This project already has a metadata field "${name}"`,
                );
            }
            throw error;
        }
    }

    async addMetadata(
        missionUUID: string,
        metadataTypeUUID: string,
        value: string | number | boolean,
    ): Promise<UpdateMissionMetadataDto> {
        const metadataType = await this.metadataTypeRepository.findOneOrFail({
            where: { uuid: metadataTypeUUID },
            relations: { project: true },
        });
        const mission = await this.missionRepository.findOneOrFail({
            where: { uuid: missionUUID },
            relations: {
                metadata: {
                    metadataType: true,
                },
                project: true,
            },
        });
        if (metadataType.project?.uuid !== mission.project?.uuid) {
            throw new BadRequestException(
                `Metadata field "${metadataType.name}" belongs to another project`,
            );
        }

        if (mission.metadata === undefined)
            throw new Error('Mission metadata is undefined');

        const existingMetadataTypeUUIDs = mission.metadata.map(
            (metadata) => metadata.metadataType?.uuid,
        );
        if (existingMetadataTypeUUIDs.includes(metadataType.uuid)) {
            throw new ConflictException('Metadata already exists');
        }

        const metadata = this.metadataRepository.create({
            metadataType,
            mission,
            ...parseOrReject(metadataType.name, metadataType.datatype, value),
        });
        await this.metadataRepository.save(metadata);
        return { success: true };
    }

    async updateMetadata(
        missionUUID: string,
        metadataTypeUUID: string,
        value: string | number | boolean,
    ): Promise<MetadataEntity> {
        const metadataType = await this.metadataTypeRepository.findOneOrFail({
            where: { uuid: metadataTypeUUID },
        });
        const existingMetadata = await this.metadataRepository.findOne({
            where: {
                metadataType: { uuid: metadataTypeUUID },
                mission: { uuid: missionUUID },
            },
            relations: {
                metadataType: true,
                mission: true,
            },
        });

        if (!existingMetadata) {
            throw new ConflictException("Metadata hasn't been set yet");
        }

        Object.assign(
            existingMetadata,
            parseOrReject(metadataType.name, metadataType.datatype, value),
        );
        return this.metadataRepository.save(existingMetadata);
    }

    /**
     * Replaces a mission's metadata with the given set.
     *
     * This is a *full replace*: any metadata whose metadata type is absent
     * from `metadata` (or is present with an empty value) is removed.
     * Metadata whose type is listed in the mission's project
     * required fields cannot be removed this way — such a request is
     * rejected rather than silently dropping the required value.
     *
     * @param missionUUID the mission to update
     * @param metadata metadata type uuid to value; the complete new metadata
     *   set
     * @throws BadRequestException if the payload would remove metadata that
     *   the project marks as required
     */
    /**
     * Rejects the request if any value doesn't fit its metadata type, e.g.
     * `abc` for a NUMBER, `13.05.2024` for a DATE or a `javascript:` LINK.
     * Call it before writing anything, so a bad value cannot leave a
     * half-created mission or a partially replaced metadata set behind.
     * Every invalid value is reported, not just the first one:
     *
     *     422 { message: 'Metadata "…" must be …; …', errors: [{ field, name, error }] }
     *
     * `field` is the metadata type uuid and `error` a short line for the
     * field.
     */
    async validateValues(
        metadata: Record<string, unknown>,
        projectUUID: string,
    ): Promise<void> {
        // PostgreSQL matches uuids case-insensitively but returns them in
        // lowercase, so look the values up by their lowercase key.
        const valuesByUUID = new Map(
            Object.entries(metadata).map(([uuid, value]) => [
                uuid.toLowerCase(),
                value,
            ]),
        );
        if (valuesByUUID.size === 0) return;
        const metadataTypes = await this.metadataTypeRepository.find({
            where: {
                uuid: In([...valuesByUUID.keys()]),
                project: { uuid: projectUUID },
            },
            select: { uuid: true, name: true, datatype: true },
        });
        // every key must be a field of the mission's project
        const known = new Set(metadataTypes.map((type) => type.uuid));
        const unknown = [...valuesByUUID.keys()].filter(
            (uuid) => !known.has(uuid),
        );
        if (unknown.length > 0) {
            throw new BadRequestException(
                `Not a metadata field of this project: ${unknown.join(', ')}`,
            );
        }

        const errors: MetadataValueError[] = [];
        const messages: string[] = [];
        for (const { uuid, name, datatype } of metadataTypes) {
            const value = valuesByUUID.get(uuid.toLowerCase());
            const parsed = parseMetadataValue(name, datatype, value);
            if (parsed.ok) continue;
            messages.push(parsed.error);
            errors.push({
                field: uuid,
                name,
                error: getMetadataValueError(datatype, value) ?? parsed.error,
            });
        }
        if (errors.length === 0) return;

        throw new UnprocessableEntityException({
            message: messages.join('; '),
            errors,
        });
    }

    async replaceMissionMetadata(
        missionUUID: string,
        metadata: Record<string, string>,
    ): Promise<UpdateMissionMetadataDto> {
        const mission = await this.missionRepository.findOneOrFail({
            where: { uuid: missionUUID },
            relations: {
                metadata: {
                    metadataType: true,
                },
                project: {
                    metadataTypes: true,
                },
            },
        });

        if (mission.metadata === undefined) {
            throw new Error('Mission metadata is undefined');
        }

        // Filter out empty values and identify metadata to keep/upsert
        const metadataToUpsert = Object.entries(metadata).filter(
            ([_, value]) => !isEmptyMetadataValue(value),
        );
        const metadataTypeUUIDsToKeep = new Set(
            metadataToUpsert.map(([uuid]) => uuid),
        );

        // Delete any existing metadata whose type is not in the list to keep
        const metadataToDelete = mission.metadata.filter(
            (existing) =>
                !metadataTypeUUIDsToKeep.has(existing.metadataType?.uuid ?? ''),
        );

        // A partial payload (e.g. from `klein mission update --metadata`) must
        // never strip metadata the project requires.
        const requiredMetadataTypeUUIDs = new Set(
            (mission.project?.metadataTypes ?? [])
                .filter((metadataType) => metadataType.required)
                .map((metadataType) => metadataType.uuid),
        );
        const requiredMetadataToDelete = metadataToDelete.filter((existing) =>
            requiredMetadataTypeUUIDs.has(existing.metadataType?.uuid ?? ''),
        );
        if (requiredMetadataToDelete.length > 0) {
            const names = requiredMetadataToDelete
                .map(
                    (existing) =>
                        existing.metadataType?.name ??
                        existing.metadataType?.uuid ??
                        '?',
                )
                .join(', ');
            throw new BadRequestException(
                `Cannot remove required metadata: ${names}. ` +
                    'This endpoint replaces the full metadata set, so every ' +
                    'metadata type required by the project must be included ' +
                    'in the request.',
            );
        }

        // Reject invalid values before anything is written, so a bad value
        // does not leave the mission with a partially replaced metadata set.
        await this.validateValues(
            Object.fromEntries(metadataToUpsert),
            mission.project?.uuid ?? '',
        );

        if (metadataToDelete.length > 0) {
            await this.metadataRepository.remove(metadataToDelete);
        }

        await Promise.all(
            metadataToUpsert.map(async ([metadataTypeUUID, value]) => {
                const existing = mission.metadata?.find(
                    (_metadata) =>
                        _metadata.metadataType?.uuid === metadataTypeUUID,
                );
                if (existing) {
                    return this.updateMetadata(
                        missionUUID,
                        metadataTypeUUID,
                        value,
                    );
                }
                return this.addMetadata(missionUUID, metadataTypeUUID, value);
            }),
        );
        return { success: true };
    }

    async deleteMetadata(uuid: string): Promise<DeleteMetadataDto> {
        await this.metadataRepository.delete({ uuid });
        return { success: true };
    }

    /**
     * Metadata types of the projects the user can read, optionally of one
     * project and filtered by (part of the) name and datatype.
     */
    async getFiltered(
        userUUID: string,
        filter: {
            name?: string | undefined;
            type?: DataType | undefined;
            projectUuid?: string | undefined;
        },
        skip: number,
        take: number,
    ): Promise<MetadataTypesDto> {
        const query = this.metadataTypeRepository
            .createQueryBuilder('metadataType')
            .leftJoinAndSelect('metadataType.project', 'project');
        query
            .andWhere(
                `project.uuid IN (${this.readableProjectsQuery(userUUID, query)})`,
            )
            // each type has one project, so the joined rows don't multiply
            // and plain OFFSET/LIMIT pages correctly (skip/take can't order
            // by an expression)
            .orderBy('lower("metadataType"."name")', 'ASC')
            .addOrderBy('project.name', 'ASC')
            .offset(skip)
            .limit(take);
        if (filter.name) {
            query.andWhere('metadataType.name ILIKE :name', {
                name: `%${escapeLike(filter.name)}%`,
            });
        }
        if (
            filter.type !== undefined &&
            filter.type !== DataType.ANY &&
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            (filter.type as any) !== ''
        ) {
            query.andWhere('metadataType.datatype = :type', {
                type: filter.type,
            });
        }
        if (filter.projectUuid) {
            query.andWhere('project.uuid = :projectUuid', {
                projectUuid: filter.projectUuid,
            });
        }
        const [metadataTypes, count] = await query.getManyAndCount();
        return {
            data: metadataTypes.map((type) => metadataTypeEntityToDto(type)),
            count,
            take,
            skip,
        };
    }

    /**
     * Field names across the projects the user can read (or the given ones),
     * for the search picker. Names are grouped ignoring case; a name whose
     * projects disagree on the datatype lists every datatype.
     */
    async getFields(
        userUUID: string,
        projectUuids: string[] | undefined,
    ): Promise<MetadataFieldsDto> {
        const query = this.metadataTypeRepository
            .createQueryBuilder('metadataType')
            .innerJoin('metadataType.project', 'project')
            .select('metadataType.uuid', 'uuid')
            .addSelect('metadataType.name', 'name')
            .addSelect('metadataType.datatype', 'datatype')
            .addSelect('project.uuid', 'projectUuid');
        query.where(
            `project.uuid IN (${this.readableProjectsQuery(userUUID, query)})`,
        );
        if (projectUuids && projectUuids.length > 0) {
            query.andWhere('project.uuid IN (:...projectUuids)', {
                projectUuids,
            });
        }
        const rows = await query.getRawMany<{
            uuid: string;
            name: string;
            datatype: DataType;
            projectUuid: string;
        }>();

        const groups = new Map<
            string,
            {
                spellings: Map<string, number>;
                datatypes: Set<DataType>;
                projects: Set<string>;
                uuids: string[];
            }
        >();
        for (const row of rows) {
            const key = row.name.toLowerCase();
            const group = groups.get(key) ?? {
                spellings: new Map<string, number>(),
                datatypes: new Set<DataType>(),
                projects: new Set<string>(),
                uuids: [],
            };
            group.spellings.set(
                row.name,
                (group.spellings.get(row.name) ?? 0) + 1,
            );
            group.datatypes.add(row.datatype);
            group.projects.add(row.projectUuid);
            group.uuids.push(row.uuid);
            groups.set(key, group);
        }
        // `toSorted` isn't available in this target; the arrays sorted are new
        /* eslint-disable unicorn/no-array-sort */
        const data = [...groups.values()]
            .map((group) => ({
                // the spelling most projects use
                name:
                    [...group.spellings.entries()].sort(
                        (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
                    )[0]?.[0] ?? '',
                datatypes: [...group.datatypes].sort(),
                projectCount: group.projects.size,
                metadataTypeUuids: group.uuids,
            }))
            .sort((a, b) => a.name.localeCompare(b.name));
        /* eslint-enable unicorn/no-array-sort */
        return { data };
    }

    /**
     * SQL for the uuids of the projects the user can read, with its
     * parameters added to `parent`.
     */
    private readableProjectsQuery(
        userUUID: string,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        parent: SelectQueryBuilder<any>,
    ): string {
        const projects = addAccessConstraintsToProjectQuery(
            this.projectRepository
                .createQueryBuilder('project')
                .subQuery()
                .select('project.uuid')
                .from(ProjectEntity, 'project'),
            userUUID,
        );
        parent.setParameters({
            ...parent.getParameters(),
            ...projects.getParameters(),
        });
        return projects.getQuery();
    }
}

/** `%` and `_` in a user's search term match themselves */
const escapeLike = (value: string): string =>
    value.replaceAll(/[\\%_]/g, (char) => `\\${char}`);
