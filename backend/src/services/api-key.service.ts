import { MissionGuardService } from '@/endpoints/auth/mission-guard.service';
import { FileQueryService } from '@/services/file-query.service';
import { ProjectGuardService } from '@/services/project-guard.service';
import { SystemAuditLogService } from '@/services/system-audit-log.service';
import {
    ApiKeyRequestsDto,
    CreatedPersonalApiKeyDto,
    CreatePersonalApiKeyDto,
    FileEventsDto,
    PersonalApiKeyDto,
    PersonalApiKeysDto,
} from '@kleinkram/api-dto';
import {
    ApiKeyEntity,
    ApiKeyPrefix,
    ApiKeyRequestEntity,
    issueApiKey,
    maskApiKeys,
    MissionEntity,
    ProjectEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import { SessionEntity } from '@kleinkram/backend-common/entities/auth/session.entity';
import {
    AccessGroupRights,
    API_KEY_INACTIVE_LISTED_DAYS,
    API_KEY_MAX_LIFETIME_DAYS,
    API_KEY_MAX_SCOPE_ENTRIES,
    API_KEY_REQUEST_RETENTION_DAYS,
    KeyTypes,
    PersonalApiKeyStatus,
    SystemEventType,
} from '@kleinkram/shared';
import {
    BadRequestException,
    ForbiddenException,
    Injectable,
    NotFoundException,
    UnauthorizedException,
} from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import {
    DataSource,
    EntityManager,
    In,
    IsNull,
    LessThan,
    Repository,
    SelectQueryBuilder,
} from 'typeorm';
import logger from '../logger';

const DAY_MS = 24 * 60 * 60 * 1000;

/** How often the last use of a key is written at most. */
export const API_KEY_LAST_USED_INTERVAL_MS = 60 * 1000;

/**
 * The web app sends the end of the chosen day, which may lie a few hours past
 * the exact maximum.
 */
const EXPIRY_SLACK_MS = DAY_MS;

const MAX_LOGGED_URL_LENGTH = 2048;

export interface ApiKeyRequestRecord {
    method: string;
    url: string;
    status: number;
    ip: string | null;
}

/**
 * Takes a share lock on the owner of a new key and checks that the session
 * of the request is still active. An email change or admin sign-out of the
 * owner holds the row lock while it ends the sessions and revokes the keys,
 * so a key written here either exists before it and gets revoked, or is
 * refused because the session ended.
 *
 * Taken first in the transaction, so it is acquired in the same order as by
 * the email change, which locks the user before the keys.
 */
const lockOwnerWithSession = async (
    manager: EntityManager,
    user: Pick<UserEntity, 'uuid'>,
    sessionUuid: string | undefined,
): Promise<void> => {
    await manager.findOne(UserEntity, {
        where: { uuid: user.uuid },
        select: { uuid: true },
        lock: { mode: 'pessimistic_read' },
    });
    if (sessionUuid === undefined) return;
    const active = await manager.exists(SessionEntity, {
        where: { uuid: sessionUuid, revokedAt: IsNull() },
    });
    if (!active) throw new UnauthorizedException('Session ended');
};

/**
 * Revokes the key unless another request already did. A concurrent request
 * waits on the row lock and then finds the key revoked, so only one of them
 * replaces or logs it.
 */
const endKey = async (
    manager: EntityManager,
    uuid: string,
): Promise<boolean> => {
    const result = await manager
        .createQueryBuilder()
        .update(ApiKeyEntity)
        .set({ deletedAt: () => 'now()' })
        .where('uuid = :uuid AND "deletedAt" IS NULL', { uuid })
        .execute();
    return result.affected === 1;
};

@Injectable()
export class ApiKeyService {
    constructor(
        @InjectDataSource() private readonly dataSource: DataSource,
        @InjectRepository(ApiKeyEntity)
        private readonly apiKeyRepository: Repository<ApiKeyEntity>,
        @InjectRepository(ApiKeyRequestEntity)
        private readonly requestRepository: Repository<ApiKeyRequestEntity>,
        @InjectRepository(ProjectEntity)
        private readonly projectRepository: Repository<ProjectEntity>,
        @InjectRepository(MissionEntity)
        private readonly missionRepository: Repository<MissionEntity>,
        private readonly projectGuardService: ProjectGuardService,
        private readonly missionGuardService: MissionGuardService,
        private readonly systemAuditLogService: SystemAuditLogService,
        private readonly fileQueryService: FileQueryService,
    ) {}

    async list(
        user: UserEntity,
        skip: number,
        take: number,
    ): Promise<PersonalApiKeysDto> {
        const listedSince = new Date(
            Date.now() - API_KEY_INACTIVE_LISTED_DAYS * DAY_MS,
        );
        const entities = await this.keysOf(user)
            .andWhere('(key."deletedAt" IS NULL OR key."deletedAt" > :since)')
            .andWhere('key."expiresAt" > :since', { since: listedSince })
            .getMany();
        // Sorted here: a user has few keys, and the paginated join of
        // TypeORM cannot order by an expression. `toSorted` is ES2023 and
        // this package targets ES2022; the mapped array is new.
        /* eslint-disable unicorn/no-array-sort */
        const keys = entities
            .map((key) => toDto(key))
            .sort(
                (a, b) =>
                    Number(a.status !== PersonalApiKeyStatus.ACTIVE) -
                        Number(b.status !== PersonalApiKeyStatus.ACTIVE) ||
                    b.createdAt.getTime() - a.createdAt.getTime(),
            );
        /* eslint-enable unicorn/no-array-sort */
        return {
            data: keys.slice(skip, skip + take),
            count: keys.length,
            skip,
            take,
        };
    }

    /**
     * @param sessionUuid - the session of the request, which must still be
     *   active once the key is written
     */
    async create(
        user: UserEntity,
        sessionUuid: string | undefined,
        body: CreatePersonalApiKeyDto,
    ): Promise<CreatedPersonalApiKeyDto> {
        checkExpiry(body.expiresAt);
        const allProjects = body.allProjects ?? false;
        const projectUuids = [...new Set(body.projectUuids)];
        const missionUuids = [...new Set(body.missionUuids)];
        if (allProjects && projectUuids.length + missionUuids.length > 0) {
            throw new BadRequestException(
                'A key for all projects lists no projects or missions',
            );
        }
        if (!allProjects && projectUuids.length + missionUuids.length === 0) {
            throw new BadRequestException(
                'Choose all projects or at least one project or mission',
            );
        }
        if (
            projectUuids.length + missionUuids.length >
            API_KEY_MAX_SCOPE_ENTRIES
        ) {
            throw new BadRequestException(
                `A key lists at most ${API_KEY_MAX_SCOPE_ENTRIES.toString()} projects and missions`,
            );
        }

        const projects = await this.readableProjects(user, projectUuids);
        const missions = await this.readableMissions(user, missionUuids);

        return this.dataSource.transaction(async (manager) => {
            await lockOwnerWithSession(manager, user, sessionUuid);
            return this.issue(
                manager,
                user,
                {
                    name: body.name.trim(),
                    expiresAt: body.expiresAt,
                    allProjects,
                    projects,
                    missions,
                    rights: body.rights,
                },
                SystemEventType.API_KEY_CREATED,
            );
        });
    }

    async rename(
        user: UserEntity,
        uuid: string,
        name: string,
    ): Promise<PersonalApiKeyDto> {
        const key = await this.findOwnKey(user, uuid);
        if (key.deletedAt) throw new NotFoundException('API key not found');
        key.name = name.trim();
        await this.dataSource.transaction(async (manager) => {
            // Locked, so concurrent renames queue up and each event names
            // the name it replaced.
            const locked = await manager.findOne(ApiKeyEntity, {
                where: { uuid },
                select: { uuid: true, name: true },
                loadEagerRelations: false,
                lock: { mode: 'pessimistic_write' },
            });
            if (!locked) throw new NotFoundException('API key not found');
            const previousName = locked.name ?? '';
            if (key.name === previousName) return;
            await manager.update(ApiKeyEntity, { uuid }, { name: key.name });
            await this.systemAuditLogService.recordApiKeyEvent(
                SystemEventType.API_KEY_RENAMED,
                user,
                {
                    apiKeyUuid: key.uuid,
                    name: key.name ?? '',
                    previousName,
                    displayHint: key.displayHint,
                },
                manager,
            );
        });
        return toDto(key);
    }

    /**
     * Replaces the key with a new secret and expiry and the same name and
     * access. The old key stops working at once; an expired key can be
     * regenerated as well.
     */
    async regenerate(
        user: UserEntity,
        sessionUuid: string | undefined,
        uuid: string,
        expiresAt: Date,
    ): Promise<CreatedPersonalApiKeyDto> {
        checkExpiry(expiresAt);
        const old = await this.findOwnKey(user, uuid);
        if (old.deletedAt) throw new NotFoundException('API key not found');

        return this.dataSource.transaction(async (manager) => {
            await lockOwnerWithSession(manager, user, sessionUuid);
            if (!(await endKey(manager, old.uuid))) {
                throw new NotFoundException('API key not found');
            }
            return this.issue(
                manager,
                user,
                {
                    name: old.name ?? '',
                    expiresAt,
                    allProjects: old.allProjects,
                    projects: old.projects ?? [],
                    missions: old.missions ?? [],
                    rights: old.rights,
                },
                SystemEventType.API_KEY_REGENERATED,
            );
        });
    }

    async revoke(user: UserEntity, uuid: string): Promise<void> {
        const key = await this.findOwnKey(user, uuid);
        if (key.deletedAt) return;
        await this.dataSource.transaction(async (manager) => {
            if (!(await endKey(manager, key.uuid))) return;
            await this.systemAuditLogService.recordApiKeyEvent(
                SystemEventType.API_KEY_REVOKED,
                user,
                {
                    apiKeyUuid: key.uuid,
                    name: key.name ?? '',
                    displayHint: key.displayHint,
                },
                manager,
            );
        });
    }

    async requests(
        user: UserEntity,
        uuid: string,
        skip: number,
        take: number,
    ): Promise<ApiKeyRequestsDto> {
        await this.findOwnKey(user, uuid);
        const [requests, count] = await this.requestRepository.findAndCount({
            where: { apiKey: { uuid } },
            order: { createdAt: 'DESC' },
            withDeleted: true,
            skip,
            take,
        });
        return {
            data: requests.map((request) => ({
                createdAt: request.createdAt,
                method: request.method,
                url: request.url,
                status: request.status,
                ip: request.ip ?? null,
            })),
            count,
            skip,
            take,
        };
    }

    async fileEvents(
        user: UserEntity,
        uuid: string,
        skip: number,
        take: number,
    ): Promise<FileEventsDto> {
        await this.findOwnKey(user, uuid);
        return this.fileQueryService.getApiKeyFileEvents(uuid, skip, take);
    }

    /** The key of the request, for `klein login --key` to show what it reaches. */
    async describe(apiKey: ApiKeyEntity): Promise<PersonalApiKeyDto> {
        if (apiKey.key_type !== KeyTypes.PERSONAL) {
            throw new ForbiddenException('Not a personal API key');
        }
        const key = await this.keysOfAnyone()
            .andWhere('key.uuid = :uuid', { uuid: apiKey.uuid })
            .getOneOrFail();
        return toDto(key);
    }

    /** Writes the last use, but only if the stored one is older than a minute. */
    async recordUse(
        apiKey: ApiKeyEntity,
        ip: string | null,
        client: string | null,
    ): Promise<void> {
        const now = new Date();
        const lastUsed = apiKey.lastUsedAt?.getTime() ?? 0;
        if (now.getTime() - lastUsed < API_KEY_LAST_USED_INTERVAL_MS) return;
        await this.apiKeyRepository
            .createQueryBuilder()
            .update()
            .set({
                lastUsedAt: now,
                lastUsedIp: ip?.slice(0, 64) ?? null,
                lastUsedClient: client?.slice(0, 32) ?? null,
            })
            .where('uuid = :uuid', { uuid: apiKey.uuid })
            .andWhere('("lastUsedAt" IS NULL OR "lastUsedAt" < :threshold)', {
                threshold: new Date(
                    now.getTime() - API_KEY_LAST_USED_INTERVAL_MS,
                ),
            })
            .execute();
    }

    async recordRequest(
        apiKey: ApiKeyEntity,
        request: ApiKeyRequestRecord,
    ): Promise<void> {
        await this.requestRepository.insert({
            apiKey: { uuid: apiKey.uuid },
            method: request.method.slice(0, 10),
            url: maskApiKeys(request.url).slice(0, MAX_LOGGED_URL_LENGTH),
            status: request.status,
            ip: request.ip?.slice(0, 64) ?? null,
        });
    }

    @Cron(CronExpression.EVERY_DAY_AT_3AM)
    async deleteOldRequests(): Promise<void> {
        const cutoff = new Date(
            Date.now() - API_KEY_REQUEST_RETENTION_DAYS * DAY_MS,
        );
        const result = await this.requestRepository.delete({
            createdAt: LessThan(cutoff),
        });
        if (result.affected) {
            logger.debug(
                `Deleted ${result.affected.toString()} API key requests older than ${API_KEY_REQUEST_RETENTION_DAYS.toString()} days`,
            );
        }
    }

    private async issue(
        manager: EntityManager,
        user: UserEntity,
        settings: {
            name: string;
            expiresAt: Date;
            allProjects: boolean;
            projects: ProjectEntity[];
            missions: MissionEntity[];
            rights: AccessGroupRights;
        },
        event:
            | SystemEventType.API_KEY_CREATED
            | SystemEventType.API_KEY_REGENERATED,
    ): Promise<CreatedPersonalApiKeyDto> {
        const issued = issueApiKey(ApiKeyPrefix.PERSONAL);
        const key = await manager.save(
            manager.create(ApiKeyEntity, {
                keyDigest: issued.keyDigest,
                displayHint: issued.displayHint,
                key_type: KeyTypes.PERSONAL,
                user,
                ...settings,
            }),
        );
        await this.systemAuditLogService.recordApiKeyEvent(
            event,
            user,
            {
                apiKeyUuid: key.uuid,
                name: settings.name,
                displayHint: issued.displayHint,
                rights: settings.rights,
                allProjects: settings.allProjects,
                projectUuids: settings.projects.map((project) => project.uuid),
                missionUuids: settings.missions.map((mission) => mission.uuid),
                expiresAt: settings.expiresAt.toISOString(),
            },
            manager,
        );
        return { key: issued.plaintext, apiKey: toDto(key) };
    }

    /** The projects to list on a key; the owner must be able to read each. */
    private async readableProjects(
        user: UserEntity,
        uuids: string[],
    ): Promise<ProjectEntity[]> {
        if (uuids.length === 0) return [];
        const projects = await this.projectRepository.findBy({
            uuid: In(uuids),
        });
        const readable = await Promise.all(
            projects.map(async (project) =>
                this.projectGuardService.hasOwnProjectRights(
                    user,
                    project.uuid,
                    AccessGroupRights.READ,
                ),
            ),
        );
        if (projects.length !== uuids.length || !readable.every(Boolean)) {
            throw new NotFoundException('Project not found');
        }
        return projects;
    }

    private async readableMissions(
        user: UserEntity,
        uuids: string[],
    ): Promise<MissionEntity[]> {
        if (uuids.length === 0) return [];
        const missions = await this.missionRepository.find({
            where: { uuid: In(uuids) },
            relations: { project: true },
        });
        const readable = await Promise.all(
            missions.map(async (mission) =>
                this.missionGuardService.canUserAccessMission(
                    user,
                    mission.uuid,
                    AccessGroupRights.READ,
                ),
            ),
        );
        if (missions.length !== uuids.length || !readable.every(Boolean)) {
            throw new NotFoundException('Mission not found');
        }
        return missions;
    }

    /** A personal key of the user, revoked ones included. */
    private async findOwnKey(
        user: UserEntity,
        uuid: string,
    ): Promise<ApiKeyEntity> {
        const key = await this.keysOf(user)
            .andWhere('key.uuid = :uuid', { uuid })
            .getOne();
        if (!key) throw new NotFoundException('API key not found');
        return key;
    }

    private keysOf(user: UserEntity): SelectQueryBuilder<ApiKeyEntity> {
        return this.keysOfAnyone().andWhere('key.userUuid = :userUuid', {
            userUuid: user.uuid,
        });
    }

    private keysOfAnyone(): SelectQueryBuilder<ApiKeyEntity> {
        return this.apiKeyRepository
            .createQueryBuilder('key')
            .withDeleted()
            .addSelect('key.deletedAt')
            .leftJoinAndSelect(
                'key.projects',
                'project',
                'project.deletedAt IS NULL',
            )
            .leftJoinAndSelect(
                'key.missions',
                'mission',
                'mission.deletedAt IS NULL',
            )
            .leftJoinAndSelect('mission.project', 'missionProject')
            .where('key.key_type = :type', { type: KeyTypes.PERSONAL });
    }
}

const checkExpiry = (expiresAt: Date): void => {
    const now = Date.now();
    if (expiresAt.getTime() <= now) {
        throw new BadRequestException('The expiry date must lie in the future');
    }
    if (
        expiresAt.getTime() >
        now + API_KEY_MAX_LIFETIME_DAYS * DAY_MS + EXPIRY_SLACK_MS
    ) {
        throw new BadRequestException(
            `An API key expires within ${API_KEY_MAX_LIFETIME_DAYS.toString()} days`,
        );
    }
};

const statusOf = (key: ApiKeyEntity): PersonalApiKeyStatus => {
    if (key.deletedAt) return PersonalApiKeyStatus.REVOKED;
    if (!key.expiresAt || key.expiresAt.getTime() <= Date.now()) {
        return PersonalApiKeyStatus.EXPIRED;
    }
    return PersonalApiKeyStatus.ACTIVE;
};

const toDto = (key: ApiKeyEntity): PersonalApiKeyDto => ({
    uuid: key.uuid,
    name: key.name ?? '',
    displayHint: key.displayHint,
    allProjects: key.allProjects,
    projects: (key.projects ?? []).map((project) => ({
        uuid: project.uuid,
        name: project.name,
    })),
    missions: (key.missions ?? []).map((mission) => ({
        uuid: mission.uuid,
        name: mission.name,
        projectUuid: mission.project?.uuid ?? '',
        projectName: mission.project?.name ?? '',
    })),
    rights: key.rights,
    status: statusOf(key),
    createdAt: key.createdAt,
    expiresAt: key.expiresAt ?? key.createdAt,
    revokedAt: key.deletedAt ?? null,
    lastUsedAt: key.lastUsedAt ?? null,
    lastUsedIp: key.lastUsedIp ?? null,
    lastUsedClient: key.lastUsedClient ?? null,
});
