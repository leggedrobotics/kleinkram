import {
    SystemAuditLogDto,
    SystemAuditLogEntryDto,
    SystemAuditLogQueryDto,
    SystemAuditLogReferenceDto,
    SystemAuditLogTargetDto,
} from '@kleinkram/api-dto';
import { auditCredentialOf } from '@kleinkram/backend-common';
import { currentRequestOrigin } from '@kleinkram/backend-common/audit/request-origin-context';
import { SystemEventEntity } from '@kleinkram/backend-common/entities/system/system-event.entity';
import { UserEntity } from '@kleinkram/backend-common/entities/user/user.entity';
import {
    AuditArea,
    AuditCredentialKind,
    MaintenanceJob,
    SystemEventType,
} from '@kleinkram/shared';
import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, Repository } from 'typeorm';

const DEFAULT_TAKE = 50;

const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const CURSOR_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

interface StreamRow {
    area: AuditArea;
    uuid: string;
    createdAt: Date;
    /** `createdAt` in UTC with the microseconds a Date drops */
    cursorTime: string;
    type: string;
    details: Record<string, unknown> | null;
    actorUuid: string | null;
    actorName: string | null;
    actionUuid: string | null;
    actionName: string | null;
    credentialKind: AuditCredentialKind | null;
    apiKeyUuid: string | null;
    apiKeyName: string | null;
    actionNameSnapshot: string | null;
    targetUuid: string | null;
    targetName: string;
    missionUuid: string | null;
    missionName: string | null;
    missionNameSnapshot: string | null;
    projectUuid: string | null;
    projectName: string | null;
    ipAddress: string | null;
    userAgent: string | null;
}

/** A condition on one audit table, given its alias */
type Condition = (table: string, area: AuditArea) => string;

/**
 * One SELECT per audit table, with the columns the log shows. Each filters on
 * its own `createdAt` index before the rows are merged.
 */
const BRANCHES: Record<AuditArea, (where: string) => string> = {
    [AuditArea.FILE]: (where) => `
        SELECT 'file' AS area, e.uuid, e."createdAt", e.type::text AS type, e.details,
               e."actorUuid", e."actionUuid", e."ipAddress", e."userAgent",
               e."credentialKind"::text AS "credentialKind", e."apiKeyUuid", e."apiKeyName",
               CASE WHEN f."deletedAt" IS NULL THEN f.uuid END AS "targetUuid",
               COALESCE(f.filename, e."filenameSnapshot") AS "targetName",
               e."missionUuid", e."actionName" AS "actionNameSnapshot",
               e."missionName" AS "missionNameSnapshot"
        FROM file_event e
        LEFT JOIN file_entity f ON f.uuid = e."fileUuid"
        WHERE ${where}`,
    [AuditArea.ACCESS]: (where) => `
        SELECT 'access' AS area, e.uuid, e."createdAt", e.type::text AS type, e.details,
               e."actorUuid", NULL::uuid AS "actionUuid", e."ipAddress", e."userAgent",
               e."credentialKind"::text AS "credentialKind", e."apiKeyUuid", e."apiKeyName",
               CASE WHEN ag."deletedAt" IS NULL THEN ag.uuid END AS "targetUuid",
               COALESCE(ag.name, e."groupName", e.details->>'name', 'Deleted group') AS "targetName",
               NULL::uuid AS "missionUuid", NULL AS "actionNameSnapshot",
               NULL AS "missionNameSnapshot"
        FROM access_group_event e
        LEFT JOIN access_group ag ON ag.uuid = e."accessGroupUuid"
        WHERE ${where}`,
    [AuditArea.SYSTEM]: (where) => `
        SELECT 'system' AS area, e.uuid, e."createdAt", e.type::text AS type, e.details,
               e."actorUuid", NULL::uuid AS "actionUuid", e."ipAddress", e."userAgent",
               e."credentialKind"::text AS "credentialKind", e."apiKeyUuid", e."apiKeyName",
               NULL::uuid AS "targetUuid", 'Instance' AS "targetName", NULL::uuid AS "missionUuid",
               NULL AS "actionNameSnapshot", NULL AS "missionNameSnapshot"
        FROM system_event e
        WHERE ${where}`,
    [AuditArea.SIGN_IN]: (where) => `
        SELECT 'sign-in' AS area, e.uuid, e."createdAt", e.type::text AS type, e.details,
               e."actorUuid", NULL::uuid AS "actionUuid",
               e.details->>'ip' AS "ipAddress", e.details->>'userAgent' AS "userAgent",
               NULL AS "credentialKind", NULL::uuid AS "apiKeyUuid", NULL AS "apiKeyName",
               tu.uuid AS "targetUuid",
               COALESCE(tu.name, e.identity, 'Unknown account') AS "targetName",
               NULL::uuid AS "missionUuid", NULL AS "actionNameSnapshot",
               NULL AS "missionNameSnapshot"
        FROM auth_event e
        LEFT JOIN "user" tu ON tu.uuid = e."userUuid"
        WHERE ${where}`,
};

const TARGET_KIND: Record<AuditArea, SystemAuditLogTargetDto['kind']> = {
    [AuditArea.FILE]: 'file',
    [AuditArea.ACCESS]: 'group',
    [AuditArea.SYSTEM]: 'instance',
    [AuditArea.SIGN_IN]: 'user',
};

/**
 * `cursorTime` (`YYYY-MM-DDTHH:MM:SS.ffffffZ`) as a number, which stays exact
 * in a double until the year 2255. A number keeps the frontend from reading it
 * as a date, which would drop the microseconds again.
 */
const microsecondsSinceEpoch = (cursorTime: string): number =>
    Date.parse(`${cursorTime.slice(0, 19)}Z`) * 1000 +
    Number(cursorTime.slice(20, 26));

/** `createdAt|uuid` of the last row of a page, base64url encoded */
const encodeCursor = (row: StreamRow): string =>
    Buffer.from(`${row.cursorTime}|${row.uuid}`).toString('base64url');

const decodeCursor = (cursor: string): { createdAt: string; uuid: string } => {
    const [createdAt = '', uuid = ''] = Buffer.from(cursor, 'base64url')
        .toString('utf8')
        .split('|');
    if (!UUID.test(uuid) || !CURSOR_TIME.test(createdAt)) {
        throw new BadRequestException('Invalid cursor');
    }
    return { createdAt, uuid };
};

@Injectable()
export class SystemAuditLogService {
    constructor(
        @InjectDataSource() private readonly dataSource: DataSource,
        @InjectRepository(SystemEventEntity)
        private readonly systemEventRepository: Repository<SystemEventEntity>,
    ) {}

    async recordSettingChange(
        actor: UserEntity,
        key: string,
        from: unknown,
        to: unknown,
        manager: EntityManager = this.systemEventRepository.manager,
    ): Promise<void> {
        await manager.save(
            manager.create(SystemEventEntity, {
                type: SystemEventType.SETTING_CHANGED,
                details: { key, from, to },
                actor,
                ...currentRequestOrigin(),
            }),
        );
    }

    async recordMaintenanceStart(
        actor: UserEntity,
        job: MaintenanceJob,
    ): Promise<void> {
        await this.systemEventRepository.save(
            this.systemEventRepository.create({
                type: SystemEventType.MAINTENANCE_STARTED,
                details: { job },
                actor,
                ...currentRequestOrigin(),
            }),
        );
    }

    async recordUserEmailChange(
        actor: UserEntity,
        user: { uuid: string; name: string },
        from: string,
        to: string,
        manager: EntityManager = this.systemEventRepository.manager,
    ): Promise<void> {
        await manager.save(
            manager.create(SystemEventEntity, {
                type: SystemEventType.USER_EMAIL_CHANGED,
                details: { userUuid: user.uuid, userName: user.name, from, to },
                actor,
                ...currentRequestOrigin(),
            }),
        );
    }

    /** Creating, regenerating, renaming or revoking a personal API key. */
    async recordApiKeyEvent(
        type:
            | SystemEventType.API_KEY_CREATED
            | SystemEventType.API_KEY_REGENERATED
            | SystemEventType.API_KEY_RENAMED
            | SystemEventType.API_KEY_REVOKED,
        actor: UserEntity,
        details: {
            apiKeyUuid: string;
            name: string;
            previousName?: string;
            displayHint: string;
            rights?: number;
            allProjects?: boolean;
            projectUuids?: string[];
            missionUuids?: string[];
            expiresAt?: string;
        },
        manager: EntityManager = this.systemEventRepository.manager,
    ): Promise<void> {
        await manager.save(
            manager.create(SystemEventEntity, {
                type,
                details,
                actor,
                ...currentRequestOrigin(),
            }),
        );
    }

    async list(query: SystemAuditLogQueryDto): Promise<SystemAuditLogDto> {
        const take = query.take ?? DEFAULT_TAKE;
        const parameters: unknown[] = [];
        const bind = (value: unknown): string => {
            parameters.push(value);
            return `$${String(parameters.length)}`;
        };

        const conditions: Condition[] = [() => 'TRUE'];
        if (query.newerThan) {
            const after = bind(query.newerThan);
            conditions.push((t) => `${t}."createdAt" > ${after}`);
        }
        if (query.from) {
            const from = bind(query.from);
            conditions.push((t) => `${t}."createdAt" >= ${from}`);
        }
        if (query.to) {
            const to = bind(query.to);
            conditions.push((t) => `${t}."createdAt" < ${to}`);
        }
        if (query.cursor) {
            const cursor = decodeCursor(query.cursor);
            const time = bind(cursor.createdAt);
            const uuid = bind(cursor.uuid);
            conditions.push(
                (t) =>
                    `(${t}."createdAt", ${t}.uuid) < (${time}::timestamptz, ${uuid}::uuid)`,
            );
        }
        if (query.actorUuid) {
            const actor = bind(query.actorUuid);
            conditions.push((t) => `${t}."actorUuid" = ${actor}`);
        }
        if (query.apiKeyUuid) {
            const apiKey = bind(query.apiKeyUuid);
            conditions.push(
                // Only system events name a key in their details: its creation, renaming and revocation.
                (t, area) =>
                    area === AuditArea.SYSTEM
                        ? `(${t}."apiKeyUuid" = ${apiKey} OR ${t}.details->>'apiKeyUuid' = ${apiKey}::text)`
                        : `${t}."apiKeyUuid" = ${apiKey}`,
            );
        }
        if (query.type) {
            const type = bind(query.type);
            conditions.push((t) => `${t}.type::text = ${type}`);
        }
        // A sign-in is made with a provider or a CLI login, never with a personal API key.
        const areas = (
            query.area ? [query.area] : Object.values(AuditArea)
        ).filter((area) => !query.apiKeyUuid || area !== AuditArea.SIGN_IN);
        if (areas.length === 0) return { data: [], nextCursor: null };
        const stream = areas
            .map((area) =>
                BRANCHES[area](
                    conditions
                        .map((condition) => condition('e', area))
                        .join(' AND '),
                ),
            )
            .join(' UNION ALL ');

        const outer = ['TRUE'];
        if (query.search) {
            const pattern = bind(`%${query.search}%`);
            outer.push(
                `(stream."targetName" ILIKE ${pattern} OR COALESCE(m.name, stream."missionNameSnapshot") ILIKE ${pattern} OR p.name ILIKE ${pattern}
                  OR EXISTS (SELECT 1 FROM project dp
                             WHERE dp.uuid::text = stream.details->>'projectUuid' AND dp.name ILIKE ${pattern})
                  OR (stream.area = 'sign-in'
                      AND EXISTS (SELECT 1 FROM auth_event ae
                                  WHERE ae.uuid = stream.uuid AND ae.identity ILIKE ${pattern})))`,
            );
        }

        const rows: StreamRow[] = await this.dataSource.query(
            `SELECT stream.*, to_char(stream."createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "cursorTime", u.name AS "actorName", t.name AS "actionName",
                    m.name AS "missionName", p.uuid AS "projectUuid", p.name AS "projectName"
             FROM (${stream}) AS stream
             LEFT JOIN "user" u ON u.uuid = stream."actorUuid"
             LEFT JOIN action a ON a.uuid = stream."actionUuid"
             LEFT JOIN action_template t ON t.uuid = a."templateUuid"
             LEFT JOIN mission m ON m.uuid = stream."missionUuid"
             LEFT JOIN project p ON p.uuid = m."projectUuid"
             WHERE ${outer.join(' AND ')}
             ORDER BY stream."createdAt" DESC, stream.uuid DESC
             LIMIT ${bind(take + 1)}`,
            parameters,
        );

        const page = rows.slice(0, take);
        const references = await this.resolveReferences(page);
        const last = page.at(-1);
        return {
            data: page.map((row) => this.toEntry(row, references)),
            nextCursor: rows.length > take && last ? encodeCursor(last) : null,
        };
    }

    private toEntry(
        row: StreamRow,
        references: Map<string, string>,
    ): SystemAuditLogEntryDto {
        const details = row.details ?? {};
        return {
            uuid: row.uuid,
            area: row.area,
            type: row.type,
            createdAt: new Date(row.createdAt),
            sortKey: microsecondsSinceEpoch(row.cursorTime),
            actor: row.actorUuid
                ? { uuid: row.actorUuid, name: row.actorName ?? 'Deleted user' }
                : null,
            action:
                row.actionUuid || row.actionNameSnapshot
                    ? {
                          uuid: row.actionUuid,
                          name:
                              row.actionName ??
                              row.actionNameSnapshot ??
                              'Action',
                      }
                    : null,
            credential: auditCredentialOf(row),
            target: {
                kind: TARGET_KIND[row.area],
                uuid: row.targetUuid,
                name: row.targetName,
                ...(row.missionUuid || row.missionNameSnapshot
                    ? {
                          mission: {
                              uuid: row.missionUuid,
                              name:
                                  row.missionName ??
                                  row.missionNameSnapshot ??
                                  'Deleted mission',
                          },
                      }
                    : {}),
                ...(row.projectUuid
                    ? {
                          project: {
                              uuid: row.projectUuid,
                              name: row.projectName ?? '',
                          },
                      }
                    : {}),
            },
            details,
            references: referencedUuids(details)
                .filter((uuid) => references.has(uuid))
                .map((uuid): SystemAuditLogReferenceDto => ({
                    uuid,
                    name: references.get(uuid) ?? '',
                })),
            ipAddress: row.ipAddress,
            userAgent: row.userAgent,
        };
    }

    /** Names of the users and projects that details refer to by UUID. */
    private async resolveReferences(
        rows: StreamRow[],
    ): Promise<Map<string, string>> {
        const uuids = [
            ...new Set(rows.flatMap((row) => referencedUuids(row.details))),
        ];
        if (uuids.length === 0) return new Map();
        const named: { uuid: string; name: string }[] =
            await this.dataSource.query(
                `SELECT uuid, name FROM "user" WHERE uuid = ANY($1::uuid[])
                 UNION ALL
                 SELECT uuid, name FROM project WHERE uuid = ANY($1::uuid[])`,
                [uuids],
            );
        return new Map(named.map(({ uuid, name }) => [uuid, name]));
    }
}

/** `userUuid`, `userUuids` and `projectUuid` as the access-group events write them */
const referencedUuids = (details: Record<string, unknown> | null): string[] => {
    if (!details) return [];
    const values = [
        details.userUuid,
        details.projectUuid,
        ...(Array.isArray(details.userUuids)
            ? (details.userUuids as unknown[])
            : []),
    ];
    return values.filter(
        (value): value is string =>
            typeof value === 'string' && UUID.test(value),
    );
};
