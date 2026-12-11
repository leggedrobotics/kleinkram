import { FileEventEntity, UserEntity } from '@kleinkram/backend-common';
import { AuditArea, FileEventType } from '@kleinkram/shared';
import { isIP } from 'node:net';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../auth/utilities';
import { createAccessGroupUsingPost, getAuthHeaders } from '../utils/api-calls';
import { database } from '../utils/database-utilities';
import { setupDatabaseHooks } from '../utils/test-helpers';

interface Entry {
    uuid: string;
    area: AuditArea;
    type: string;
    sortKey: number;
    createdAt: string;
    actor: { uuid: string | null; name: string } | null;
    target: { kind: string; uuid: string | null; name: string };
    details: Record<string, unknown>;
    references: { uuid: string | null; name: string }[];
    ipAddress: string | null;
    userAgent: string | null;
}

interface Page {
    data: Entry[];
    nextCursor: string | null;
}

const getAuditLog = async (
    user: UserEntity,
    query: Record<string, string> = {},
): Promise<Response> =>
    fetch(
        `${DEFAULT_URL}/system/audit-log?${new URLSearchParams(query).toString()}`,
        { headers: getAuthHeaders(user) },
    );

const readAuditLog = async (
    user: UserEntity,
    query: Record<string, string> = {},
): Promise<Page> => {
    const response = await getAuditLog(user, query);
    expect(response.status).toBe(200);
    return (await response.json()) as Page;
};

const setFoxglovePreview = async (
    user: UserEntity,
    enabled: boolean,
    userAgent?: string,
): Promise<Response> =>
    fetch(`${DEFAULT_URL}/system/settings`, {
        method: 'PUT',
        headers: {
            ...getAuthHeaders(user),
            ...(userAgent === undefined
                ? {}
                : // eslint-disable-next-line @typescript-eslint/naming-convention
                  { 'User-Agent': userAgent }),
            // eslint-disable-next-line @typescript-eslint/naming-convention
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({ foxglovePreviewEnabled: enabled }),
    });

const saveFileEvent = async (
    actor: UserEntity,
    filename: string,
    createdAt: Date,
): Promise<void> => {
    const repository = database.getRepository(FileEventEntity);
    await repository.save(
        repository.create({
            type: FileEventType.DOWNLOADED,
            filenameSnapshot: filename,
            actor: { uuid: actor.uuid },
            createdAt,
        }),
    );
};

const admin = async (): Promise<UserEntity> => {
    const { user } = await generateAndFetchDatabaseUser('internal', 'admin');
    return user;
};

describe('System Audit Log', () => {
    setupDatabaseHooks();

    test.each([
        ['an internal user', 'internal'],
        ['an external user', 'external'],
    ] as const)(
        'should return 403 Forbidden if %s reads the audit log or the access config',
        async (_, kind) => {
            const { user } = await generateAndFetchDatabaseUser(kind, 'user');

            const log = await getAuditLog(user);
            const config = await fetch(`${DEFAULT_URL}/system/access-config`, {
                headers: getAuthHeaders(user),
            });

            expect(log.status).toBe(403);
            expect(config.status).toBe(403);
        },
    );

    test('should record a setting change with the old and new value', async () => {
        const user = await admin();

        await setFoxglovePreview(user, false);

        const { data } = await readAuditLog(user, { area: AuditArea.SYSTEM });
        expect(data).toHaveLength(1);
        expect(data[0]).toMatchObject({
            type: 'SETTING_CHANGED',
            actor: { uuid: user.uuid, name: user.name },
            target: { kind: 'instance', uuid: null },
            details: { key: 'foxglovePreviewEnabled', from: true, to: false },
        });
    });

    test('should record the IP address and user agent of the request', async () => {
        const user = await admin();

        await setFoxglovePreview(user, false, 'audit-log-test/1.0');

        const { data } = await readAuditLog(user, { area: AuditArea.SYSTEM });
        expect(data[0]?.userAgent).toBe('audit-log-test/1.0');
        expect(isIP(data[0]?.ipAddress ?? '')).not.toBe(0);
    });

    test('if the request has an empty user agent, should record null', async () => {
        const user = await admin();

        await setFoxglovePreview(user, false, ' '.repeat(3));

        const { data } = await readAuditLog(user, { area: AuditArea.SYSTEM });
        expect(data[0]?.userAgent).toBeNull();
    });

    test('should record the IP address and user agent of an access group event', async () => {
        const user = await admin();

        await createAccessGroupUsingPost({ name: 'origin-group' }, user, []);

        const { data } = await readAuditLog(user, { area: AuditArea.ACCESS });
        expect(data[0]?.userAgent).toEqual(expect.any(String));
        expect(isIP(data[0]?.ipAddress ?? '')).not.toBe(0);
    });

    test('should cut a long user agent to 512 characters', async () => {
        const user = await admin();

        await setFoxglovePreview(user, false, 'x'.repeat(600));

        const { data } = await readAuditLog(user, { area: AuditArea.SYSTEM });
        expect(data[0]?.userAgent).toBe('x'.repeat(512));
    });

    test('if a setting is saved with its current value, should record nothing', async () => {
        const user = await admin();

        await setFoxglovePreview(user, true);

        const { data } = await readAuditLog(user, { area: AuditArea.SYSTEM });
        expect(data).toHaveLength(0);
    });

    test('should record the start of a maintenance job', async () => {
        const user = await admin();

        const response = await fetch(
            `${DEFAULT_URL}/files/maintenance/backfill-recording-times`,
            { method: 'POST', headers: getAuthHeaders(user) },
        );

        expect(response.status).toBe(201);
        const { data } = await readAuditLog(user, { area: AuditArea.SYSTEM });
        expect(data[0]).toMatchObject({
            type: 'MAINTENANCE_STARTED',
            details: { job: 'BACKFILL_RECORDING_TIMES' },
        });
    });

    test('should merge file, access group and system events newest first', async () => {
        const user = await admin();
        await saveFileEvent(user, 'old.bag', new Date(Date.now() - 60_000));
        await createAccessGroupUsingPost({ name: 'audit-group' }, user, []);
        await setFoxglovePreview(user, false);

        const { data } = await readAuditLog(user);

        expect(data.map((entry) => entry.area)).toEqual([
            AuditArea.SYSTEM,
            AuditArea.ACCESS,
            AuditArea.FILE,
        ]);
        expect(data[1]).toMatchObject({
            type: 'CREATE_GROUP',
            target: { kind: 'group', name: 'audit-group' },
        });
        expect(data[2]).toMatchObject({
            type: 'DOWNLOADED',
            target: { kind: 'file', uuid: null, name: 'old.bag' },
        });
    });

    test('should page through the log with the cursor without repeating an entry', async () => {
        const user = await admin();
        const start = Date.now() - 60_000;
        for (let index = 0; index < 5; index++) {
            await saveFileEvent(user, `${String(index)}.bag`, new Date(start));
        }

        const first = await readAuditLog(user, { take: '3' });
        expect(first.nextCursor).not.toBeNull();
        const second = await readAuditLog(user, {
            take: '3',
            cursor: first.nextCursor ?? '',
        });

        expect(first.data).toHaveLength(3);
        expect(second.data).toHaveLength(2);
        expect(second.nextCursor).toBeNull();
        const names = [...first.data, ...second.data].map(
            (entry) => entry.target.name,
        );
        expect(new Set(names).size).toBe(5);
    });

    test('should page through entries that differ only in microseconds without skipping one', async () => {
        const user = await admin();
        for (let index = 0; index < 4; index++) {
            await saveFileEvent(user, `${String(index)}.bag`, new Date());
        }
        await database.query(
            `UPDATE file_event
             SET "createdAt" = '2026-01-01T00:00:00.000000Z'::timestamptz
                 + make_interval(secs => (row_number * 0.000001)::double precision)
             FROM (SELECT uuid, row_number() OVER (ORDER BY uuid) AS row_number FROM file_event) AS ranked
             WHERE ranked.uuid = file_event.uuid`,
        );

        const names: string[] = [];
        let cursor = '';
        do {
            const page = await readAuditLog(user, {
                take: '1',
                ...(cursor ? { cursor } : {}),
            });
            names.push(...page.data.map((entry) => entry.target.name));
            cursor = page.nextCursor ?? '';
        } while (cursor);

        expect(names).toHaveLength(4);
        expect(new Set(names).size).toBe(4);
    });

    test('should give entries in the same millisecond a sort key in the order of the log', async () => {
        const user = await admin();
        for (let index = 0; index < 3; index++) {
            await saveFileEvent(user, `${String(index)}.bag`, new Date());
        }
        await database.query(
            `UPDATE file_event
             SET "createdAt" = '2026-01-01T00:00:00.000000Z'::timestamptz
                 + make_interval(secs => (row_number * 0.000001)::double precision)
             FROM (SELECT uuid, row_number() OVER (ORDER BY uuid) AS row_number FROM file_event) AS ranked
             WHERE ranked.uuid = file_event.uuid`,
        );

        const { data } = await readAuditLog(user);
        const keys = data.map((entry) => entry.sortKey);

        const start = Date.parse('2026-01-01T00:00:00Z') * 1000;
        expect(keys).toEqual([start + 3, start + 2, start + 1]);
    });

    test('should return only entries newer than `newerThan`', async () => {
        const user = await admin();
        const now = Date.now();
        await saveFileEvent(user, 'before.bag', new Date(now - 60_000));
        await saveFileEvent(user, 'after.bag', new Date(now - 1000));

        const { data } = await readAuditLog(user, {
            newerThan: new Date(now - 30_000).toISOString(),
        });

        expect(data.map((entry) => entry.target.name)).toEqual(['after.bag']);
    });

    test('should filter by search, area and actor', async () => {
        const user = await admin();
        const other = await admin();
        await saveFileEvent(user, 'highway.bag', new Date());
        await saveFileEvent(other, 'urban.bag', new Date());

        const bySearch = await readAuditLog(user, { search: 'HIGHWAY' });
        const byActor = await readAuditLog(user, { actorUuid: other.uuid });
        const byArea = await readAuditLog(user, { area: AuditArea.ACCESS });

        expect(bySearch.data.map((entry) => entry.target.name)).toEqual([
            'highway.bag',
        ]);
        expect(byActor.data.map((entry) => entry.target.name)).toEqual([
            'urban.bag',
        ]);
        expect(byArea.data).toHaveLength(0);
    });

    test('should return 400 Bad Request for a malformed cursor', async () => {
        const user = await admin();

        const response = await getAuditLog(user, { cursor: 'not-a-cursor' });

        expect(response.status).toBe(400);
    });

    test('should return the access group config to an admin', async () => {
        const user = await admin();

        const response = await fetch(`${DEFAULT_URL}/system/access-config`, {
            headers: getAuthHeaders(user),
        });

        expect(response.status).toBe(200);
        const config = (await response.json()) as {
            path: string;
            allowExternalUsers: boolean;
            domains: { domain: string; groupUuids: string[] }[];
            groups: { uuid: string; name: string }[];
            json: string;
        };
        expect(config.path).toMatch(/access_config.*\.json$/);
        expect(config.domains.length).toBeGreaterThan(0);
        expect(JSON.parse(config.json)).toBeInstanceOf(Object);
    });
});
