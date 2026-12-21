import { appVersion } from '@/app-version';
import {
    CreatedPersonalApiKeyDto,
    PersonalApiKeyDto,
    PersonalApiKeysDto,
} from '@kleinkram/api-dto';
import {
    ActionEntity,
    ApiKeyEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import { AccessGroupRights, ActionState, TriggerType } from '@kleinkram/shared';
import { randomUUID } from 'node:crypto';
import {
    createActionUsingPost,
    createMissionUsingPost,
    createProjectUsingPost,
    getAuthHeaders,
} from '../utils/api-calls';
import { database } from '../utils/database-utilities';
import { createActionApiKey, setupDatabaseHooks } from '../utils/test-helpers';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from './utilities';

const DAY_MS = 24 * 60 * 60 * 1000;

const inDays = (days: number): string =>
    new Date(Date.now() + days * DAY_MS).toISOString();

const keyHeaders = (key: string): Record<string, string> => ({
    // eslint-disable-next-line @typescript-eslint/naming-convention
    'kleinkram-client-version': appVersion,
    // eslint-disable-next-line @typescript-eslint/naming-convention
    'x-api-key': key,
});

const statusOf = async (
    path: string,
    headers: Record<string, string>,
): Promise<number> => {
    const response = await call(path, headers);
    return response.status;
};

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

const createKey = async (
    user: UserEntity,
    body: Record<string, unknown>,
): Promise<CreatedPersonalApiKeyDto> => {
    const response = await call('/api-keys', getAuthHeaders(user), 'POST', {
        name: 'test key',
        expiresAt: inDays(30),
        rights: AccessGroupRights.READ,
        ...body,
    });
    expect(response.status).toBe(201);
    return (await response.json()) as CreatedPersonalApiKeyDto;
};

const createTemplate = async (
    user: UserEntity,
    accessRights: AccessGroupRights,
): Promise<string> =>
    createActionUsingPost(
        {
            name: `key-template-${randomUUID().slice(0, 8)}`,
            description: 'Personal API key test template',
            accessRights,
            dockerImage: 'hello-world',
            maxRuntime: 10,
            cpuCores: 1,
            cpuMemory: 2,
            gpuMemory: 0,
        },
        user,
    );

const webhook = (missionUuid: string, templateUuid: string, name: string) => ({
    name,
    description: 'desc',
    missionUuid,
    templateUuid,
    type: TriggerType.WEBHOOK,
    config: {},
});

const projectUuidsSeenBy = async (key: string): Promise<string[]> => {
    const response = await call('/projects?take=100', keyHeaders(key));
    expect(response.status).toBe(200);
    const body = (await response.json()) as { data: { uuid: string }[] };
    return body.data.map((project) => project.uuid);
};

/** Waits until some query waits for a row lock. */
const waitForBlockedQuery = async (): Promise<void> => {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
        const rows = (await database.query(
            'SELECT 1 FROM pg_locks WHERE NOT granted',
        )) as unknown[];
        if (rows.length > 0) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error('no query waited for the lock');
};

describe('Personal API keys', () => {
    setupDatabaseHooks();

    let owner: UserEntity;
    let projectA: string;
    let projectB: string;
    let missionA1: string;
    let missionA2: string;

    beforeEach(async () => {
        ({ user: owner } = await generateAndFetchDatabaseUser(
            'internal',
            'user',
        ));
        const suffix = randomUUID().slice(0, 8);
        const project = async (name: string): Promise<string> =>
            createProjectUsingPost(
                {
                    name: `${name}_${suffix}`,
                    description: 'Personal API key test project',
                    requiredMetadataTypes: [],
                    accessGroups: [
                        {
                            userUuid: owner.uuid,
                            rights: AccessGroupRights.DELETE,
                        },
                    ],
                },
                owner,
            );
        const mission = async (name: string, projectUuid: string) =>
            createMissionUsingPost(
                {
                    name: `${name}_${suffix}`,
                    projectUUID: projectUuid,
                    metadata: {},
                    ignoreMissingMetadata: true,
                },
                owner,
            );
        projectA = await project('key_project_a');
        projectB = await project('key_project_b');
        missionA1 = await mission('key_mission_a1', projectA);
        missionA2 = await mission('key_mission_a2', projectA);
    }, 60_000);

    test('should hand out a kkp_ key once and list it without the key', async () => {
        const created = await createKey(owner, { projectUuids: [projectA] });
        expect(created.key).toMatch(/^kkp_[0-9A-Za-z]{36}$/);
        expect(created.apiKey.displayHint).toBe(
            `kkp_…${created.key.slice(-4)}`,
        );

        const response = await call('/api-keys', getAuthHeaders(owner));
        const list = (await response.json()) as PersonalApiKeysDto;
        expect(list.count).toBe(1);
        expect(JSON.stringify(list)).not.toContain(created.key);
        expect(list.data[0]?.projects.map((p) => p.uuid)).toEqual([projectA]);
    });

    test('should list only the projects in the scope of the key', async () => {
        const { key } = await createKey(owner, { projectUuids: [projectA] });
        const seen = await projectUuidsSeenBy(key);
        expect(seen).toContain(projectA);
        expect(seen).not.toContain(projectB);
    });

    test('if a key lists a mission, should reach that mission and not its siblings', async () => {
        const { key } = await createKey(owner, { missionUuids: [missionA1] });

        const own = await call(`/missions/${missionA1}`, keyHeaders(key));
        const sibling = await call(`/missions/${missionA2}`, keyHeaders(key));
        expect(own.status).toBe(200);
        expect(sibling.status).toBe(403);
        expect(await projectUuidsSeenBy(key)).toEqual([projectA]);
    });

    test('if a key covers all projects, should reach every project of the owner', async () => {
        const { key } = await createKey(owner, { allProjects: true });
        const seen = await projectUuidsSeenBy(key);
        expect(seen).toEqual(expect.arrayContaining([projectA, projectB]));
    });

    test('if a key is read-only, should not create a mission', async () => {
        const { key } = await createKey(owner, { projectUuids: [projectA] });
        const response = await call('/missions', keyHeaders(key), 'POST', {
            name: 'not_allowed',
            projectUUID: projectA,
            metadata: {},
            ignoreMissingMetadata: true,
        });
        expect(response.status).toBe(403);
    });

    test('if a key has write rights, should create a mission in its project', async () => {
        const { key } = await createKey(owner, {
            projectUuids: [projectA],
            rights: AccessGroupRights.WRITE,
        });
        const response = await call('/missions', keyHeaders(key), 'POST', {
            name: `allowed_${randomUUID().slice(0, 8)}`,
            projectUUID: projectA,
            metadata: {},
            ignoreMissingMetadata: true,
        });
        expect(response.status).toBe(201);
    });

    test("if the owner has fewer rights than the key, should apply the owner's rights", async () => {
        const { user: reader } = await generateAndFetchDatabaseUser(
            'external',
            'user',
        );
        const readable = await createProjectUsingPost(
            {
                name: `key_readable_${randomUUID().slice(0, 8)}`,
                description: 'Project the reader may only read',
                requiredMetadataTypes: [],
                accessGroups: [
                    { userUuid: reader.uuid, rights: AccessGroupRights.READ },
                ],
            },
            owner,
        );
        const { key } = await createKey(reader, {
            projectUuids: [readable],
            rights: AccessGroupRights.DELETE,
        });

        expect(await statusOf(`/projects/${readable}`, keyHeaders(key))).toBe(
            200,
        );
        const write = await call('/missions', keyHeaders(key), 'POST', {
            name: 'not_allowed',
            projectUUID: readable,
            metadata: {},
            ignoreMissingMetadata: true,
        });
        expect(write.status).toBe(403);
    });

    test('if the owner cannot read a project, should refuse to create a key for it', async () => {
        const { user: outsider } = await generateAndFetchDatabaseUser(
            'external',
            'user',
        );
        const response = await call(
            '/api-keys',
            getAuthHeaders(outsider),
            'POST',
            {
                name: 'outsider key',
                expiresAt: inDays(30),
                rights: AccessGroupRights.READ,
                projectUuids: [projectA],
            },
        );
        expect(response.status).toBe(404);
    });

    test('if the expiry is more than a year away, should answer 400', async () => {
        const response = await call(
            '/api-keys',
            getAuthHeaders(owner),
            'POST',
            {
                name: 'too long',
                expiresAt: inDays(400),
                rights: AccessGroupRights.READ,
                allProjects: true,
            },
        );
        expect(response.status).toBe(400);
    });

    test('if a key has expired, should answer 401', async () => {
        const created = await createKey(owner, { allProjects: true });
        await database
            .getRepository(ApiKeyEntity)
            .update(
                { uuid: created.apiKey.uuid },
                { expiresAt: new Date(Date.now() - 1000) },
            );
        expect(await statusOf('/projects', keyHeaders(created.key))).toBe(401);
    });

    test('if a key lists a mission, should not read the actions of its siblings', async () => {
        const templateUuid = await createTemplate(
            owner,
            AccessGroupRights.READ,
        );
        const action = async (missionUuid: string): Promise<string> => {
            const saved = await database.getRepository(ActionEntity).save({
                state: ActionState.DONE,
                mission: { uuid: missionUuid },
                template: { uuid: templateUuid },
                creator: { uuid: owner.uuid },
            });
            return saved.uuid;
        };
        const own = await action(missionA1);
        const sibling = await action(missionA2);
        const { key } = await createKey(owner, { missionUuids: [missionA1] });

        expect(await statusOf(`/actions/${own}`, keyHeaders(key))).toBe(200);
        expect(await statusOf(`/actions/${sibling}`, keyHeaders(key))).toBe(
            403,
        );
        expect(
            await statusOf(`/actions/${sibling}/logs`, keyHeaders(key)),
        ).toBe(403);
    });

    test('if a key has write rights, should not create a trigger whose template needs more', async () => {
        const deleteTemplate = await createTemplate(
            owner,
            AccessGroupRights.DELETE,
        );
        const writeTemplate = await createTemplate(
            owner,
            AccessGroupRights.WRITE,
        );
        const { key } = await createKey(owner, {
            projectUuids: [projectA],
            rights: AccessGroupRights.WRITE,
        });

        const refused = await call(
            '/triggers',
            keyHeaders(key),
            'POST',
            webhook(missionA1, deleteTemplate, 'delete-trigger'),
        );
        expect(refused.status).toBe(403);

        const created = await call(
            '/triggers',
            keyHeaders(key),
            'POST',
            webhook(missionA1, writeTemplate, 'write-trigger'),
        );
        expect(created.status).toBe(201);
        const { uuid } = (await created.json()) as { uuid: string };
        const switched = await call(
            `/triggers/${uuid}`,
            keyHeaders(key),
            'PATCH',
            { templateUuid: deleteTemplate },
        );
        expect(switched.status).toBe(403);
    });

    test('if a key is revoked, should answer 401', async () => {
        const created = await createKey(owner, { allProjects: true });
        const revoke = await call(
            `/api-keys/${created.apiKey.uuid}`,
            getAuthHeaders(owner),
            'DELETE',
        );
        expect(revoke.status).toBe(200);
        expect(await statusOf('/projects', keyHeaders(created.key))).toBe(401);
    });

    test('if a key is revoked, should list it as revoked after the active keys', async () => {
        const revoked = await createKey(owner, { allProjects: true });
        await call(
            `/api-keys/${revoked.apiKey.uuid}`,
            getAuthHeaders(owner),
            'DELETE',
        );
        const active = await createKey(owner, { allProjects: true });

        const response = await call('/api-keys', getAuthHeaders(owner));
        const { data } = (await response.json()) as {
            data: { uuid: string; status: string; revokedAt: string | null }[];
        };
        const uuids = data.map((key) => key.uuid);
        const listed = data.find((key) => key.uuid === revoked.apiKey.uuid);
        expect(listed?.status).toBe('revoked');
        expect(listed?.revokedAt).not.toBeNull();
        expect(uuids.indexOf(active.apiKey.uuid)).toBeLessThan(
            uuids.indexOf(revoked.apiKey.uuid),
        );
    });

    test('if a key is regenerated, should accept only the new key', async () => {
        const created = await createKey(owner, { projectUuids: [projectA] });
        const response = await call(
            `/api-keys/${created.apiKey.uuid}/regenerate`,
            getAuthHeaders(owner),
            'POST',
            { expiresAt: inDays(7) },
        );
        expect(response.status).toBe(201);
        const regenerated = (await response.json()) as CreatedPersonalApiKeyDto;

        expect(await statusOf('/projects', keyHeaders(created.key))).toBe(401);
        expect(await projectUuidsSeenBy(regenerated.key)).toEqual([projectA]);
        expect(regenerated.apiKey.name).toBe('test key');
    });

    test('if a key is regenerated twice at once, should issue one replacement', async () => {
        const created = await createKey(owner, { projectUuids: [projectA] });
        const regenerate = async () =>
            call(
                `/api-keys/${created.apiKey.uuid}/regenerate`,
                getAuthHeaders(owner),
                'POST',
                { expiresAt: inDays(7) },
            );
        const responses = await Promise.all([
            regenerate(),
            regenerate(),
            regenerate(),
        ]);
        const statuses = responses.map((response) => response.status);

        expect(statuses.filter((status) => status === 201)).toHaveLength(1);
        expect(
            await database.getRepository(ApiKeyEntity).countBy({
                user: { uuid: owner.uuid },
            }),
        ).toBe(1);
    });

    test('if a request uses a personal key, should not manage keys', async () => {
        const { key } = await createKey(owner, { allProjects: true });
        const response = await call('/api-keys', keyHeaders(key), 'POST', {
            name: 'successor',
            expiresAt: inDays(30),
            rights: AccessGroupRights.READ,
            allProjects: true,
        });
        expect(response.status).toBe(401);
    });

    test("if a request uses a personal key, should not list the owner's action keys or permissions", async () => {
        const { key } = await createKey(owner, { missionUuids: [missionA1] });

        expect(await statusOf('/users/me/api-keys', keyHeaders(key))).toBe(401);
        expect(await statusOf('/users/me/permissions', keyHeaders(key))).toBe(
            401,
        );
    });

    test("if a request uses an action key, should not list the launcher's action keys or permissions", async () => {
        const actionKey = await createActionApiKey({
            missionUuid: missionA1,
            userUuid: owner.uuid,
            rights: AccessGroupRights.READ,
        });

        expect(
            await statusOf('/users/me/api-keys', keyHeaders(actionKey.apikey)),
        ).toBe(401);
        expect(
            await statusOf(
                '/users/me/permissions',
                keyHeaders(actionKey.apikey),
            ),
        ).toBe(401);
    });

    test("if an admin's key covers all projects, should not act as admin", async () => {
        const { user: admin } = await generateAndFetchDatabaseUser(
            'external',
            'admin',
        );
        const { key } = await createKey(admin, { allProjects: true });

        expect(await statusOf('/users', keyHeaders(key))).toBe(401);
        expect(await projectUuidsSeenBy(key)).not.toContain(projectA);
    });

    test('should describe the key of the request', async () => {
        const created = await createKey(owner, { missionUuids: [missionA1] });
        const response = await call(
            '/api-keys/current',
            keyHeaders(created.key),
        );
        expect(response.status).toBe(200);
        const current = (await response.json()) as PersonalApiKeyDto;
        expect(current.uuid).toBe(created.apiKey.uuid);
        expect(current.missions[0]?.projectUuid).toBe(projectA);
    });

    test('should log the requests made with a key and record its last use', async () => {
        const created = await createKey(owner, { projectUuids: [projectA] });
        await call(`/projects/${projectA}`, keyHeaders(created.key));

        let requests: {
            data: { method: string; url: string; status: number }[];
        } = { data: [] };
        for (
            let attempt = 0;
            attempt < 20 && requests.data.length === 0;
            attempt++
        ) {
            await new Promise((resolve) => setTimeout(resolve, 100));
            const response = await call(
                `/api-keys/${created.apiKey.uuid}/requests`,
                getAuthHeaders(owner),
            );
            requests = (await response.json()) as typeof requests;
        }
        expect(requests.data[0]).toMatchObject({
            method: 'GET',
            url: `/projects/${projectA}`,
            status: 200,
        });

        const stored = await database
            .getRepository(ApiKeyEntity)
            .findOneByOrFail({ uuid: created.apiKey.uuid });
        expect(stored.lastUsedAt).not.toBeNull();
        expect(stored.lastUsedClient).toBe(appVersion);
    });

    test('if the last use is less than a minute old, should not write it again', async () => {
        const created = await createKey(owner, { projectUuids: [projectA] });
        const repository = database.getRepository(ApiKeyEntity);
        const waitForLastUse = async (after: Date): Promise<Date | null> => {
            for (let attempt = 0; attempt < 20; attempt++) {
                const stored = await repository.findOneByOrFail({
                    uuid: created.apiKey.uuid,
                });
                if (stored.lastUsedAt && stored.lastUsedAt > after) {
                    return stored.lastUsedAt;
                }
                await new Promise((resolve) => setTimeout(resolve, 100));
            }
            return null;
        };

        const recent = new Date(Date.now() - 10_000);
        await repository.update(
            { uuid: created.apiKey.uuid },
            { lastUsedAt: recent },
        );
        await call(`/projects/${projectA}`, keyHeaders(created.key));
        expect(await waitForLastUse(recent)).toBeNull();

        const old = new Date(Date.now() - 2 * 60_000);
        await repository.update(
            { uuid: created.apiKey.uuid },
            { lastUsedAt: old },
        );
        await call(`/projects/${projectA}`, keyHeaders(created.key));
        expect(await waitForLastUse(old)).not.toBeNull();
    });

    test('if the owner is signed out while a key is being created, should refuse the key', async () => {
        // what an email change or admin sign-out holds until it commits
        const runner = database.createQueryRunner();
        await runner.connect();
        await runner.startTransaction();
        try {
            await runner.query(
                'SELECT uuid FROM "user" WHERE uuid = $1 FOR UPDATE',
                [owner.uuid],
            );
            await runner.query(
                `UPDATE user_session SET "revokedAt" = now(), "revokedReason" = 'admin'
                 WHERE "userUuid" = $1 AND "revokedAt" IS NULL`,
                [owner.uuid],
            );

            const pending = call('/api-keys', getAuthHeaders(owner), 'POST', {
                name: 'raced key',
                expiresAt: inDays(30),
                rights: AccessGroupRights.READ,
                allProjects: true,
            });
            await waitForBlockedQuery();
            await runner.commitTransaction();

            const response = await pending;
            expect(response.status).toBe(401);
        } finally {
            if (runner.isTransactionActive) await runner.rollbackTransaction();
            await runner.release();
        }
        expect(
            await database
                .getRepository(ApiKeyEntity)
                .count({ where: { user: { uuid: owner.uuid } } }),
        ).toBe(0);
    });
});
