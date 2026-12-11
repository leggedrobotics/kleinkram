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
import { UserEntity } from '@kleinkram/backend-common/entities/user/user.entity';
import env from '@kleinkram/backend-common/environment';
import { DataType, ProjectEventType } from '@kleinkram/shared';
import { getMetadataValueError } from '@kleinkram/validation';
import {
    BadRequestException,
    ConflictException,
    Injectable,
    NotFoundException,
    OnModuleInit,
    UnprocessableEntityException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
    DataSource,
    EntityManager,
    In,
    QueryFailedError,
    Repository,
    SelectQueryBuilder,
} from 'typeorm';
import logger from '../logger';
import {
    isEmptyMetadataValue,
    MetadataValueColumns,
    parseMetadataValue,
    storedMetadataValue,
} from './metadata-values';
import {
    Change,
    changedFields,
    ProjectAuditService,
    ProjectEvent,
} from './project-audit.service';
import { escapeLike } from './utilities';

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

/** The properties of a metadata field the audit log compares */
const fieldValues = (
    field: MetadataTypeEntity,
): {
    name: string;
    type: DataType;
    description: string | null;
    required: boolean;
} => ({
    name: field.name,
    type: field.datatype,
    description: field.description ?? null,
    required: field.required,
});

const fieldCreated = (
    project: ProjectEntity,
    field: MetadataTypeEntity,
    actor: UserEntity,
): ProjectEvent => ({
    type: ProjectEventType.METADATA_TYPE_CREATED,
    project,
    actor,
    details: { metadataTypeUuid: field.uuid, ...fieldValues(field) },
});

/** One invalid metadata value in a 422 response */
interface MetadataValueError {
    /** uuid of the metadata type */
    field: string;
    name: string;
    error: string;
}

@Injectable()
export class MetadataService implements OnModuleInit {
    constructor(
        @InjectRepository(MetadataTypeEntity)
        private metadataTypeRepository: Repository<MetadataTypeEntity>,
        @InjectRepository(MissionEntity)
        private missionRepository: Repository<MissionEntity>,
        @InjectRepository(ProjectEntity)
        private projectRepository: Repository<ProjectEntity>,
        private readonly dataSource: DataSource,
        private readonly projectAudit: ProjectAuditService,
    ) {}

    /**
     * With `DEV`, TypeORM builds the schema with `synchronize`, which skips
     * the unique index on `lower(name)` (see `MetadataTypeEntity`). Create
     * it here, as the migration does, so development and test databases
     * also keep names unique per project, and concurrent moves that both
     * create a field insert it only once.
     */
    async onModuleInit(): Promise<void> {
        if (!env.DEV) return;
        try {
            await this.dataSource.query(
                `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_metadata_type_project_lower_name" ON "metadata_type" ("projectUuid", lower("name")) WHERE "deletedAt" IS NULL`,
            );
        } catch (error) {
            // e.g. a development database that already has duplicate names
            logger.error(
                `Could not create the unique index on metadata field names: ${String(error)}`,
            );
        }
    }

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
        actor: UserEntity,
    ): Promise<MetadataTypeDto> {
        const project = await this.projectRepository.findOneOrFail({
            where: { uuid: projectUUID },
        });
        const name = body.name.trim();
        await this.assertNameIsFree(projectUUID, name);
        const saved = await this.saveUnique(
            this.dataSource.manager,
            this.metadataTypeRepository.create({
                name,
                datatype: body.type,
                description: body.description,
                required: body.required ?? false,
                project,
            }),
            name,
        );
        await this.projectAudit.log(fieldCreated(project, saved, actor));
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
        actor: UserEntity,
    ): Promise<MetadataTypeDto> {
        return this.dataSource.transaction(async (manager) => {
            const metadataType = await this.lockProjectMetadataType(
                manager,
                projectUUID,
                metadataTypeUUID,
            );
            const before = fieldValues(metadataType);
            if (body.name !== undefined) {
                const name = body.name.trim();
                if (name.toLowerCase() !== metadataType.name.toLowerCase()) {
                    await this.assertNameIsFree(projectUUID, name, manager);
                }
                metadataType.name = name;
            }
            if (
                body.type !== undefined &&
                body.type !== metadataType.datatype
            ) {
                // the lock keeps values from being written until the type
                // has changed, so the count stays true
                const valueCount = await manager.count(MetadataEntity, {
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
            if (body.required !== undefined) {
                metadataType.required = body.required;
            }
            const saved = await this.saveUnique(
                manager,
                metadataType,
                metadataType.name,
            );
            const changes = changedFields(before, fieldValues(saved));
            if (Object.keys(changes).length > 0) {
                await this.projectAudit.record(manager, {
                    type: ProjectEventType.METADATA_TYPE_UPDATED,
                    project: await manager.findOneByOrFail(ProjectEntity, {
                        uuid: projectUUID,
                    }),
                    actor,
                    details: {
                        metadataTypeUuid: saved.uuid,
                        field: before.name,
                        ...changes,
                    },
                });
            }
            return metadataTypeEntityToDto(saved);
        });
    }

    /**
     * Deletes a field. A field that missions still use is kept unless
     * `force` is set, which deletes their values too.
     */
    async deleteMetadataType(
        projectUUID: string,
        metadataTypeUUID: string,
        force: boolean,
        actor: UserEntity,
    ): Promise<void> {
        await this.dataSource.transaction(async (manager) => {
            const metadataType = await this.lockProjectMetadataType(
                manager,
                projectUUID,
                metadataTypeUUID,
            );
            const valueCount = await manager.count(MetadataEntity, {
                where: { metadataType: { uuid: metadataType.uuid } },
            });
            if (valueCount > 0 && !force) {
                throw new ConflictException(
                    `"${metadataType.name}" is set on ${String(valueCount)} ` +
                        'mission(s). Delete with force=true to remove the values too.',
                );
            }
            await manager.delete(MetadataEntity, {
                metadataType: { uuid: metadataType.uuid },
            });
            await manager.delete(MetadataTypeEntity, {
                uuid: metadataType.uuid,
            });
            await this.projectAudit.record(manager, {
                type: ProjectEventType.METADATA_TYPE_DELETED,
                project: await manager.findOneByOrFail(ProjectEntity, {
                    uuid: projectUUID,
                }),
                actor,
                details: {
                    metadataTypeUuid: metadataType.uuid,
                    name: metadataType.name,
                    type: metadataType.datatype,
                    values: valueCount,
                },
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
        actor: UserEntity,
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
        await this.projectAudit.log(
            ...saved.map((type) => fieldCreated(project, type, actor)),
        );
        return saved.map((type) => metadataTypeEntityToDto(type));
    }

    /**
     * Sets which of the project's fields are required: the given ones are,
     * all others aren't. Uuids of other projects' fields are rejected.
     */
    async setRequiredMetadataTypes(
        projectUUID: string,
        metadataTypeUUIDs: string[],
        actor: UserEntity,
    ): Promise<void> {
        const wanted = new Set(metadataTypeUUIDs.map((u) => u.toLowerCase()));
        await this.dataSource.transaction(async (manager) => {
            // locked in a fixed order until the events are written, so the
            // `before` of each event is the value the update replaces
            const metadataTypes = await manager
                .createQueryBuilder(MetadataTypeEntity, 'metadataType')
                .where('metadataType.projectUuid = :projectUUID', {
                    projectUUID,
                })
                .orderBy('metadataType.uuid', 'ASC')
                .setLock('pessimistic_write')
                .getMany();
            const own = new Set(metadataTypes.map((type) => type.uuid));
            // eslint-disable-next-line unicorn/prefer-set-methods -- not in this target
            const foreign = [...wanted].filter((uuid) => !own.has(uuid));
            if (foreign.length > 0) {
                throw new BadRequestException(
                    `Not a metadata field of this project: ${foreign.join(', ')}`,
                );
            }

            const flipped = metadataTypes.filter(
                (type) => type.required !== wanted.has(type.uuid),
            );
            if (flipped.length === 0) return;
            // only `required` is written, so a rename or type change that
            // waited for the lock is not undone with the values read above
            await manager
                .createQueryBuilder()
                .update(MetadataTypeEntity)
                .set({ required: () => '"uuid" = ANY(:wanted)' })
                .where('"uuid" IN (:...flipped)', {
                    flipped: flipped.map((type) => type.uuid),
                })
                .setParameter('wanted', [...wanted])
                .execute();

            const project = await manager.findOneByOrFail(ProjectEntity, {
                uuid: projectUUID,
            });
            await this.projectAudit.record(
                manager,
                ...flipped.map((type) => ({
                    type: ProjectEventType.METADATA_TYPE_UPDATED,
                    project,
                    actor,
                    details: {
                        metadataTypeUuid: type.uuid,
                        field: type.name,
                        required: {
                            before: type.required,
                            after: !type.required,
                        },
                    },
                })),
            );
        });
    }

    /**
     * Loads a field of the project and locks it until the transaction ends.
     * Value writes lock the field for share (`lockForValues`), so a type
     * change or a delete waits for them, and they wait for it.
     */
    private async lockProjectMetadataType(
        manager: EntityManager,
        projectUUID: string,
        metadataTypeUUID: string,
    ): Promise<MetadataTypeEntity> {
        const metadataType = await manager
            .createQueryBuilder(MetadataTypeEntity, 'metadataType')
            .where('metadataType.uuid = :metadataTypeUUID', {
                metadataTypeUUID,
            })
            .andWhere('metadataType.projectUuid = :projectUUID', {
                projectUUID,
            })
            .setLock('pessimistic_write')
            .getOne();
        if (!metadataType) {
            throw new NotFoundException(
                'Metadata field not found in this project',
            );
        }
        metadataType.project = { uuid: projectUUID } as ProjectEntity;
        return metadataType;
    }

    /**
     * The field a value is written for, locked for share until the
     * transaction ends: its type can't change and it can't be deleted
     * while the value is parsed and saved.
     */
    private async lockForValues(
        manager: EntityManager,
        metadataTypeUUID: string,
        projectUUID: string,
    ): Promise<MetadataTypeEntity> {
        const metadataType = await manager
            .createQueryBuilder(MetadataTypeEntity, 'metadataType')
            .where('metadataType.uuid = :metadataTypeUUID', {
                metadataTypeUUID,
            })
            .andWhere('metadataType.projectUuid = :projectUUID', {
                projectUUID,
            })
            .setLock('pessimistic_read')
            .getOne();
        if (!metadataType) {
            throw new NotFoundException(
                "Metadata field not found in the mission's project",
            );
        }
        return metadataType;
    }

    /**
     * Locks the mission row until the transaction ends and returns its
     * project. A move locks it for update and value writes lock it for
     * share, so a value is never written for the old project's field
     * while the mission moves.
     */
    private async lockMission(
        manager: EntityManager,
        missionUUID: string,
        mode: 'pessimistic_read' | 'pessimistic_write',
    ): Promise<string> {
        const row = await manager
            .createQueryBuilder(MissionEntity, 'mission')
            .select('mission.projectUuid', 'projectUuid')
            .where('mission.uuid = :missionUUID', { missionUUID })
            .setLock(mode)
            .getRawOne<{ projectUuid: string }>();
        if (!row) throw new NotFoundException('Mission not found');
        return row.projectUuid;
    }

    private async assertNameIsFree(
        projectUUID: string,
        name: string,
        manager: EntityManager = this.dataSource.manager,
    ): Promise<void> {
        const existing = await manager
            .createQueryBuilder(MetadataTypeEntity, 'metadataType')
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
        manager: EntityManager,
        metadataType: MetadataTypeEntity,
        name: string,
    ): Promise<MetadataTypeEntity> {
        try {
            return await manager.save(metadataType);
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

    /**
     * Moves a mission to another project together with its metadata. Fields
     * belong to one project, so each value moves to the target's field of
     * the same name (ignoring case). A field the target doesn't have is
     * created there as an optional field. If the target has the name with
     * another type, nothing is moved (409).
     */
    async moveMissionToProject(
        missionUUID: string,
        targetProjectUUID: string,
        actor: UserEntity,
    ): Promise<void> {
        await this.dataSource.transaction(async (manager) => {
            // no value is written to the mission while it moves, and the
            // target's fields keep their type and stay until it has moved
            const sourceProjectUUID = await this.lockMission(
                manager,
                missionUUID,
                'pessimistic_write',
            );
            const createdFields: string[] = [];
            const values = await manager.find(MetadataEntity, {
                where: { mission: { uuid: missionUUID } },
                relations: { metadataType: true },
            });
            // in uuid order, like every other writer that locks several
            // fields, so none of them waits for another in a cycle
            const targetFields = await manager
                .createQueryBuilder(MetadataTypeEntity, 'metadataType')
                .where('metadataType.projectUuid = :targetProjectUUID', {
                    targetProjectUUID,
                })
                .orderBy('metadataType.uuid', 'ASC')
                .setLock('pessimistic_read')
                .getMany();
            const byName = new Map(
                targetFields.map((field) => [field.name.toLowerCase(), field]),
            );

            const conflicts = values
                .map((value) => value.metadataType)
                .filter(
                    (source): source is MetadataTypeEntity =>
                        source !== undefined &&
                        byName.has(source.name.toLowerCase()) &&
                        byName.get(source.name.toLowerCase())?.datatype !==
                            source.datatype,
                )
                .map(
                    (source) =>
                        `"${source.name}" is ${source.datatype} here but ` +
                        `${String(byName.get(source.name.toLowerCase())?.datatype)} in the target project`,
                );
            if (conflicts.length > 0) {
                throw new ConflictException(
                    `Can't move the mission: ${conflicts.join('; ')}.`,
                );
            }

            for (const value of values) {
                const source = value.metadataType;
                if (!source) continue;
                let target = byName.get(source.name.toLowerCase());
                if (!target) {
                    target = await this.createFieldForMove(
                        manager,
                        targetProjectUUID,
                        source,
                    );
                    byName.set(target.name.toLowerCase(), target);
                    createdFields.push(target.name);
                }
                await manager.update(
                    MetadataEntity,
                    { uuid: value.uuid },
                    { metadataType: { uuid: target.uuid } },
                );
            }

            await manager
                .createQueryBuilder()
                .relation(MissionEntity, 'project')
                .of(missionUUID)
                .set(targetProjectUUID);

            if (sourceProjectUUID === targetProjectUUID) return;
            const [mission, sourceProject, targetProject] = await Promise.all([
                manager.findOneByOrFail(MissionEntity, {
                    uuid: missionUUID,
                }),
                manager.findOneByOrFail(ProjectEntity, {
                    uuid: sourceProjectUUID,
                }),
                manager.findOneByOrFail(ProjectEntity, {
                    uuid: targetProjectUUID,
                }),
            ]);
            await this.projectAudit.record(manager, {
                type: ProjectEventType.MISSION_MOVED,
                project: targetProject,
                previousProject: sourceProject,
                mission,
                actor,
                details: {
                    project: {
                        before: sourceProject.name,
                        after: targetProject.name,
                    },
                    ...(createdFields.length > 0
                        ? { createdMetadataTypes: createdFields }
                        : {}),
                },
            });
        });
    }

    /**
     * Creates a field a moved value needs in the target project. Another
     * move may create the same field at the same time: the insert then
     * waits for it and does nothing, and the field it created is used, if
     * it has the same datatype.
     */
    private async createFieldForMove(
        manager: EntityManager,
        targetProjectUUID: string,
        source: MetadataTypeEntity,
    ): Promise<MetadataTypeEntity> {
        await manager
            .createQueryBuilder()
            .insert()
            .into(MetadataTypeEntity)
            .values({
                name: source.name,
                datatype: source.datatype,
                description: source.description,
                required: false,
                project: { uuid: targetProjectUUID },
            })
            .orIgnore()
            .execute();
        const target = await manager
            .createQueryBuilder(MetadataTypeEntity, 'metadataType')
            .where('metadataType.projectUuid = :targetProjectUUID', {
                targetProjectUUID,
            })
            .andWhere('lower(metadataType.name) = lower(:name)', {
                name: source.name,
            })
            .setLock('pessimistic_read')
            .getOne();
        if (target?.datatype !== source.datatype) {
            throw new ConflictException(
                `Can't move the mission: "${source.name}" is ` +
                    `${source.datatype} here but ` +
                    `${String(target?.datatype)} in the target project.`,
            );
        }
        return target;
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

        await this.dataSource.transaction(async (manager) => {
            // parse with the type as it is while the value is saved, for
            // the project the mission is in while it is saved
            const projectUUID = await this.lockMission(
                manager,
                missionUUID,
                'pessimistic_read',
            );
            const locked = await this.lockForValues(
                manager,
                metadataType.uuid,
                projectUUID,
            );
            const metadata = manager.create(MetadataEntity, {
                metadataType: locked,
                mission,
                ...parseOrReject(locked.name, locked.datatype, value),
            });
            await manager.save(metadata);
        });
        return { success: true };
    }

    async updateMetadata(
        missionUUID: string,
        metadataTypeUUID: string,
        value: string | number | boolean,
    ): Promise<MetadataEntity> {
        return this.dataSource.transaction(async (manager) => {
            // parse with the type as it is while the value is saved, for
            // the project the mission is in while it is saved
            const projectUUID = await this.lockMission(
                manager,
                missionUUID,
                'pessimistic_read',
            );
            const metadataType = await this.lockForValues(
                manager,
                metadataTypeUUID,
                projectUUID,
            );
            const existingMetadata = await manager.findOne(MetadataEntity, {
                where: {
                    metadataType: { uuid: metadataTypeUUID },
                    mission: { uuid: missionUUID },
                },
            });
            if (!existingMetadata) {
                throw new ConflictException("Metadata hasn't been set yet");
            }
            const parsed = parseOrReject(
                metadataType.name,
                metadataType.datatype,
                value,
            );
            // only the value columns: the row keeps its field and mission
            await manager.update(
                MetadataEntity,
                { uuid: existingMetadata.uuid },
                parsed,
            );
            return Object.assign(existingMetadata, parsed, { metadataType });
        });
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
        manager: EntityManager = this.dataSource.manager,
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
        const metadataTypes = await manager.find(MetadataTypeEntity, {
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
        actor: UserEntity,
    ): Promise<UpdateMissionMetadataDto> {
        // Filter out empty values and identify metadata to keep/upsert
        const metadataToUpsert = Object.entries(metadata).filter(
            ([_, value]) => !isEmptyMetadataValue(value),
        );
        const metadataTypeUUIDsToKeep = new Set(
            metadataToUpsert.map(([uuid]) => uuid.toLowerCase()),
        );

        await this.dataSource.transaction(async (manager) => {
            // locked for update, so a concurrent replace reads the values
            // this one saves and its event starts from them
            const projectUUID = await this.lockMission(
                manager,
                missionUUID,
                'pessimistic_write',
            );
            // Reject invalid values before anything is written, so a bad value
            // does not leave the mission with a partially replaced metadata set.
            await this.validateValues(
                Object.fromEntries(metadataToUpsert),
                projectUUID,
                manager,
            );

            // Every field the replace touches is locked before its name and
            // value are read, in uuid order like `setRequiredMetadataTypes`,
            // so a rename waits and two lockers never wait for each other.
            const current = await manager
                .createQueryBuilder(MetadataEntity, 'metadata')
                .select('metadata.metadataTypeUuid', 'uuid')
                .where('metadata.missionUuid = :missionUUID', { missionUUID })
                .getRawMany<{ uuid: string }>();
            const touched = [
                ...new Set([
                    ...current.map((row) => row.uuid),
                    ...metadataTypeUUIDsToKeep,
                ]),
            ];
            if (touched.length > 0) {
                await manager
                    .createQueryBuilder(MetadataTypeEntity, 'metadataType')
                    .where('metadataType.uuid IN (:...touched)', { touched })
                    .orderBy('metadataType.uuid', 'ASC')
                    .setLock('pessimistic_read')
                    .getMany();
            }

            const mission = await manager.findOneOrFail(MissionEntity, {
                where: { uuid: missionUUID },
                relations: { metadata: { metadataType: true }, project: true },
            });
            if (mission.metadata === undefined) {
                throw new Error('Mission metadata is undefined');
            }

            // Delete any existing metadata whose type is not in the list to keep
            const metadataToDelete = mission.metadata.filter(
                (existing) =>
                    !metadataTypeUUIDsToKeep.has(
                        existing.metadataType?.uuid ?? '',
                    ),
            );

            // A partial payload (e.g. from `klein mission update --metadata`)
            // must never strip metadata the project requires.
            const requiredMetadataToDelete = metadataToDelete.filter(
                (existing) => existing.metadataType?.required === true,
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

            // by field uuid; the names are only read for the event
            const changes = new Map<string, Change & { name: string }>();
            for (const existing of mission.metadata) {
                if (existing.metadataType) {
                    changes.set(existing.metadataType.uuid, {
                        name: existing.metadataType.name,
                        before: storedMetadataValue(existing),
                        after: null,
                    });
                }
            }

            if (metadataToDelete.length > 0) {
                await manager.remove(metadataToDelete);
            }
            for (const [metadataTypeUUID, value] of metadataToUpsert) {
                const field = await this.lockForValues(
                    manager,
                    metadataTypeUUID,
                    projectUUID,
                );
                const parsed = parseOrReject(field.name, field.datatype, value);
                const existing = mission.metadata.find(
                    (row) => row.metadataType?.uuid === field.uuid,
                );
                await (existing
                    ? manager.update(
                          MetadataEntity,
                          { uuid: existing.uuid },
                          parsed,
                      )
                    : manager.save(
                          manager.create(MetadataEntity, {
                              metadataType: field,
                              mission,
                              ...parsed,
                          }),
                      ));
                changes.set(field.uuid, {
                    name: field.name,
                    before: changes.get(field.uuid)?.before ?? null,
                    after: storedMetadataValue(parsed),
                });
            }

            // `fromEntries` defines own properties, `__proto__` included
            const changed = Object.fromEntries(
                [...changes.values()]
                    .filter(({ before, after }) => before !== after)
                    .map(({ name, before, after }) => [
                        name,
                        { before, after },
                    ]),
            );
            if (mission.project && Object.keys(changed).length > 0) {
                await this.projectAudit.record(manager, {
                    type: ProjectEventType.MISSION_METADATA_CHANGED,
                    project: mission.project,
                    mission,
                    actor,
                    details: { metadata: changed },
                });
            }
        });
        return { success: true };
    }

    async deleteMetadata(
        uuid: string,
        actor: UserEntity,
    ): Promise<DeleteMetadataDto> {
        await this.dataSource.transaction(async (manager) => {
            const row = await manager.findOne(MetadataEntity, {
                where: { uuid },
                relations: { mission: true },
            });
            if (row?.mission) {
                // the same lock as a replace, so the event names the value
                // that is deleted
                await this.lockMission(
                    manager,
                    row.mission.uuid,
                    'pessimistic_write',
                );
            }
            const existing = await manager.findOne(MetadataEntity, {
                where: { uuid },
                relations: { metadataType: true, mission: { project: true } },
            });
            await manager.delete(MetadataEntity, { uuid });
            const project = existing?.mission?.project;
            if (existing?.mission && project && existing.metadataType) {
                await this.projectAudit.record(manager, {
                    type: ProjectEventType.MISSION_METADATA_CHANGED,
                    project,
                    mission: existing.mission,
                    actor,
                    details: {
                        metadata: {
                            [existing.metadataType.name]: {
                                before: storedMetadataValue(existing),
                                after: null,
                            },
                        },
                    },
                });
            }
        });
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
