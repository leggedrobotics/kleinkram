import { appVersion } from '@/app-version';
import type {
    AuditCredentialDto,
    CreatedPersonalApiKeyDto,
    FileEventDto,
    FileEventsDto,
} from '@kleinkram/api-dto';
import {
    ApiKeyEntity,
    FileEntity,
    FileEventEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import {
    buildFile,
    insertFile,
} from '@kleinkram/backend-common/entities/file/file-version.helpers';
import { SystemEventEntity } from '@kleinkram/backend-common/entities/system/system-event.entity';
import {
    AccessGroupRights,
    AuditArea,
    AuditCredentialKind,
    FileEventType,
    FileState,
    FileType,
    SystemEventType,
} from '@kleinkram/shared';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../auth/utilities';
import { createMissionUsingPost, getAuthHeaders } from '../utils/api-calls';
import { database } from '../utils/database-utilities';
import {
    setupDatabaseHooks,
    setupTestEnvironment,
} from '../utils/test-helpers';

const DAY_MS = 24 * 60 * 60 * 1000;

const call = async (
    path: string,
    headers: Record<string, string>,
    method = 'GET',
    body?: unknown,
): Promise<Response> =>
    fetch(`${DEFAULT_URL}${path}`, {
        method,
        headers: {
            ...headers,
            ...(body === undefined
                ? {}
                : // eslint-disable-next-line @typescript-eslint/naming-convention
                  { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
    });

const keyHeaders = (key: string): Record<string, string> => ({
    // eslint-disable-next-line @typescript-eslint/naming-convention
    'kleinkram-client-version': appVersion,
    // eslint-disable-next-line @typescript-eslint/naming-convention
    'x-api-key': key,
});

interface AuditLogEntry {
    type: string;
    details: Record<string, unknown>;
    actor: { uuid: string } | null;
    credential: AuditCredentialDto | null;
}

/** A file in a mission of its own and a second mission to move it to. */
const setupFile = async (): Promise<{
    owner: UserEntity;
    file: FileEntity;
    targetUuid: string;
}> => {
    const {
        user: owner,
        projectUuid,
        missionUuid,
    } = await setupTestEnvironment(
        'audit-credential@kleinkram.dev',
        'Audit Credential User',
    );
    const targetUuid = await createMissionUsingPost(
        {
            name: 'target_mission',
            projectUUID: projectUuid,
            metadata: {},
            ignoreMissingMetadata: true,
        },
        owner,
    );
    const file = await insertFile(
        database.manager,
        buildFile({
            filename: 'credential.yaml',
            mission: { uuid: missionUuid },
            creator: { uuid: owner.uuid },
            date: new Date(),
            type: FileType.YAML,
            size: 1,
            state: FileState.OK,
        }),
    );
    return { owner, file, targetUuid };
};

const createKey = async (
    user: UserEntity,
    name: string,
): Promise<CreatedPersonalApiKeyDto> => {
    const response = await call('/api-keys', getAuthHeaders(user), 'POST', {
        name,
        expiresAt: new Date(Date.now() + 30 * DAY_MS).toISOString(),
        rights: AccessGroupRights.DELETE,
        allProjects: true,
    });
    expect(response.status).toBe(201);
    return (await response.json()) as CreatedPersonalApiKeyDto;
};

const move = async (
    headers: Record<string, string>,
    file: FileEntity,
    missionUuid: string,
): Promise<void> => {
    const response = await call('/files', headers, 'PATCH', {
        fileUUIDs: [file.uuid],
        missionUUID: missionUuid,
    });
    expect(response.status).toBe(200);
};

const moveEvent = async (
    user: UserEntity,
    file: FileEntity,
): Promise<FileEventDto | undefined> => {
    const response = await call(
        `/files/${file.uuid}/events`,
        getAuthHeaders(user),
    );
    expect(response.status).toBe(200);
    const { data } = (await response.json()) as FileEventsDto;
    return data.find(({ type }) => type === FileEventType.MOVED);
};

const keyAuditLog = async (
    admin: UserEntity,
    apiKeyUuid: string,
    area?: AuditArea,
): Promise<AuditLogEntry[]> => {
    const parameters = new URLSearchParams({ apiKeyUuid });
    if (area) parameters.set('area', area);
    const response = await call(
        `/system/audit-log?${parameters.toString()}`,
        getAuthHeaders(admin),
    );
    expect(response.status).toBe(200);
    const { data } = (await response.json()) as { data: AuditLogEntry[] };
    return data;
};

describe('Audit log credential', () => {
    setupDatabaseHooks();

    test('if a file is moved with a personal API key, should record the key and its name', async () => {
        const { owner, file, targetUuid } = await setupFile();
        const created = await createKey(owner, 'laptop');

        await move(keyHeaders(created.key), file, targetUuid);

        const event = await moveEvent(owner, file);
        expect(event?.credential).toEqual({
            kind: AuditCredentialKind.PERSONAL_API_KEY,
            apiKey: { uuid: created.apiKey.uuid, name: 'laptop' },
        });
    });

    test('if a file is moved in the web app, should record a web session and no key', async () => {
        const { owner, file, targetUuid } = await setupFile();

        await move(getAuthHeaders(owner), file, targetUuid);

        const event = await moveEvent(owner, file);
        expect(event?.credential).toEqual({
            kind: AuditCredentialKind.WEB_SESSION,
            apiKey: null,
        });
        const stored = await database
            .getRepository(FileEventEntity)
            .findOneByOrFail({ uuid: event?.uuid ?? '' });
        expect(stored.apiKeyUuid).toBeNull();
    });

    test('if the key is deleted, should keep the event with the name of the key', async () => {
        const { owner, file, targetUuid } = await setupFile();
        const created = await createKey(owner, 'old laptop');
        await move(keyHeaders(created.key), file, targetUuid);

        await database
            .getRepository(ApiKeyEntity)
            .delete({ uuid: created.apiKey.uuid });

        const event = await moveEvent(owner, file);
        expect(event?.credential).toEqual({
            kind: AuditCredentialKind.PERSONAL_API_KEY,
            apiKey: { uuid: null, name: 'old laptop' },
        });
    });

    test('should record creating, renaming and revoking a key with its owner and no secret', async () => {
        const { user: admin } = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        );
        const { user: owner } = await generateAndFetchDatabaseUser(
            'internal',
            'user',
        );
        const created = await createKey(owner, 'ci');
        const renamed = await call(
            `/api-keys/${created.apiKey.uuid}`,
            getAuthHeaders(owner),
            'PATCH',
            { name: 'ci runner' },
        );
        expect(renamed.status).toBe(200);
        const revoked = await call(
            `/api-keys/${created.apiKey.uuid}`,
            getAuthHeaders(owner),
            'DELETE',
        );
        expect(revoked.status).toBe(200);

        const entries = await keyAuditLog(admin, created.apiKey.uuid);
        expect(entries.map((entry) => entry.type)).toEqual([
            SystemEventType.API_KEY_REVOKED,
            SystemEventType.API_KEY_RENAMED,
            SystemEventType.API_KEY_CREATED,
        ]);
        for (const entry of entries) {
            expect(entry.actor?.uuid).toBe(owner.uuid);
            expect(entry.credential?.kind).toBe(
                AuditCredentialKind.WEB_SESSION,
            );
        }
        expect(entries[1]?.details).toMatchObject({
            previousName: 'ci',
            name: 'ci runner',
        });
        expect(entries[2]?.details.name).toBe('ci');

        const stored = await database
            .getRepository(SystemEventEntity)
            .find({ select: { details: true } });
        expect(JSON.stringify(stored)).not.toContain(created.key);
        expect(JSON.stringify(stored)).not.toContain(created.key.slice(4, 20));
    });

    test('if a key is renamed twice at once, should record the name each rename replaced', async () => {
        const { user: admin } = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        );
        const { user: owner } = await generateAndFetchDatabaseUser(
            'internal',
            'user',
        );
        const created = await createKey(owner, 'ci');
        const responses = await Promise.all(
            ['runner', 'laptop'].map(async (name) =>
                call(
                    `/api-keys/${created.apiKey.uuid}`,
                    getAuthHeaders(owner),
                    'PATCH',
                    { name },
                ),
            ),
        );
        expect(responses.map((response) => response.status)).toEqual([
            200, 200,
        ]);

        const entries = await keyAuditLog(admin, created.apiKey.uuid);
        const renames = entries.filter(
            (entry) =>
                entry.type === (SystemEventType.API_KEY_RENAMED as string),
        );
        expect(renames).toHaveLength(2);
        // createdAt is the transaction start, so list order need not follow
        // the order in which the renames took the row lock.
        const first = renames.find(
            (entry) => entry.details.previousName === 'ci',
        );
        const second = renames.find((entry) => entry !== first);
        expect(first).toBeDefined();
        expect(second?.details.previousName).toBe(first?.details.name);
    });

    test('if filtered by a key, should list its lifecycle and the events made with it', async () => {
        const { owner, file, targetUuid } = await setupFile();
        const created = await createKey(owner, 'robot');
        await move(keyHeaders(created.key), file, targetUuid);

        const entries = await keyAuditLog(owner, created.apiKey.uuid);
        expect(entries.map((entry) => entry.type)).toEqual([
            FileEventType.MOVED,
            SystemEventType.API_KEY_CREATED,
        ]);
    });

    test('if filtered by a key and the sign-in area, should return no entries', async () => {
        const { owner } = await setupFile();
        const created = await createKey(owner, 'robot');

        expect(
            await keyAuditLog(owner, created.apiKey.uuid, AuditArea.SIGN_IN),
        ).toEqual([]);
    });
});
