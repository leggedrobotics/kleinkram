import { appVersion } from '@/app-version';
import type { CreatedPersonalApiKeyDto } from '@kleinkram/api-dto';
import { UserEntity } from '@kleinkram/backend-common';
import { AccessGroupRights } from '@kleinkram/shared';
import { randomUUID } from 'node:crypto';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../auth/utilities';
import {
    createMissionUsingPost,
    createProjectUsingPost,
    getAuthHeaders,
} from '../utils/api-calls';
import { createActionApiKey, setupDatabaseHooks } from '../utils/test-helpers';

const API = `${DEFAULT_URL}/integrations/lichtblick`;
// the API reads the same .env as the tests
const LICHTBLICK_ORIGIN = new URL(
    process.env.LICHTBLICK_URL ?? 'http://localhost:8005',
).origin;

interface Layout {
    id: string;
    layoutId: string;
    name: string;
    data: Record<string, unknown>;
    workspace: string;
    permission: string;
    updatedAt: string;
}

interface Token {
    token: string;
    workspace: string;
    expiresIn: number;
}

interface Fixture {
    owner: UserEntity;
    writer: UserEntity;
    reader: UserEntity;
    stranger: UserEntity;
    projectUuid: string;
    missionUuid: string;
}

/** A mission in a new project; `writer` may write to it, `reader` only read. */
async function setup(label: string): Promise<Fixture> {
    const { user: owner } = await generateAndFetchDatabaseUser(
        'internal',
        'admin',
    );
    // external: no access through the default group of internal users
    const { user: writer } = await generateAndFetchDatabaseUser(
        'external',
        'user',
    );
    const { user: reader } = await generateAndFetchDatabaseUser(
        'external',
        'user',
    );
    const { user: stranger } = await generateAndFetchDatabaseUser(
        'external',
        'user',
    );
    const projectUuid = await createProjectUsingPost(
        {
            name: `lichtblick_${label}_${String(Date.now())}`,
            description: 'Lichtblick layouts test project',
            requiredMetadataTypes: [],
            accessGroups: [
                { userUuid: writer.uuid, rights: AccessGroupRights.WRITE },
                { userUuid: reader.uuid, rights: AccessGroupRights.READ },
            ],
        },
        owner,
    );
    const missionUuid = await createMissionUsingPost(
        {
            name: `lichtblick_${label}`,
            projectUUID: projectUuid,
            metadata: {},
            ignoreMissingMetadata: true,
        },
        owner,
    );
    return { owner, writer, reader, stranger, projectUuid, missionUuid };
}

async function requestToken(
    user: UserEntity,
    missionUuid: string,
): Promise<Response> {
    return fetch(`${DEFAULT_URL}/lichtblick/token`, {
        method: 'POST',
        headers: {
            ...getAuthHeaders(user),
            // eslint-disable-next-line @typescript-eslint/naming-convention
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({ missionUuid }),
    });
}

async function requestTokenWithKey(
    key: string,
    missionUuid: string,
): Promise<Response> {
    return fetch(`${DEFAULT_URL}/lichtblick/token`, {
        method: 'POST',
        headers: {
            // eslint-disable-next-line @typescript-eslint/naming-convention
            'x-api-key': key,
            // eslint-disable-next-line @typescript-eslint/naming-convention
            'kleinkram-client-version': appVersion,
            // eslint-disable-next-line @typescript-eslint/naming-convention
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({ missionUuid }),
    });
}

async function tokenOf(user: UserEntity, missionUuid: string): Promise<string> {
    const response = await requestToken(user, missionUuid);
    expect(response.ok).toBe(true);
    return ((await response.json()) as Token).token;
}

/** A request as Lichtblick sends it: bearer token, no cookies, no client version. */
async function lichtblick(
    token: string | undefined,
    method: string,
    path: string,
    body?: unknown,
): Promise<Response> {
    const headers: Record<string, string> = {
        // eslint-disable-next-line @typescript-eslint/naming-convention
        'Api-Version': '1.0',
        // eslint-disable-next-line @typescript-eslint/naming-convention
        'Content-Type': 'application/json',
    };
    if (token !== undefined) headers.Authorization = `Bearer ${token}`;
    return fetch(`${API}/${path}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
}

const layoutBody = (
    name = 'Shared layout',
    layoutId = randomUUID(),
): Record<string, unknown> => ({
    layoutId,
    name,
    data: { configById: {}, layout: 'Plot!a', globalVariables: {} },
    permission: 'ORG_WRITE',
});

async function share(
    token: string,
    projectUuid: string,
    body = layoutBody(),
): Promise<Layout> {
    const response = await lichtblick(
        token,
        'POST',
        `workspaces/${projectUuid}/layout`,
        body,
    );
    expect(response.status).toBe(200);
    return ((await response.json()) as { data: { layout: Layout } }).data
        .layout;
}

async function list(token: string, projectUuid: string): Promise<Layout[]> {
    const response = await lichtblick(
        token,
        'GET',
        `workspaces/${projectUuid}/layouts?`,
    );
    expect(response.status).toBe(200);
    return ((await response.json()) as { data: Layout[] }).data;
}

describe('Lichtblick token', () => {
    setupDatabaseHooks();

    test('should give a user who can read the mission a token for its project', async () => {
        const { reader, missionUuid, projectUuid } = await setup('token');

        const response = await requestToken(reader, missionUuid);

        expect(response.status).toBe(201);
        const token = (await response.json()) as Token;
        expect(token.workspace).toBe(projectUuid);
        expect(token.token).not.toBe('');
        expect(token.expiresIn).toBeGreaterThan(0);
    });

    test('should return 403 Forbidden if the user cannot read the mission', async () => {
        const { stranger, missionUuid } = await setup('token_stranger');

        const response = await requestToken(stranger, missionUuid);

        expect(response.status).toBe(403);
    });

    test('should return 403 Forbidden for a personal API key of a user who can read the mission', async () => {
        const { writer, missionUuid } = await setup('token_personal_key');
        const created = await fetch(`${DEFAULT_URL}/api-keys`, {
            method: 'POST',
            headers: {
                ...getAuthHeaders(writer),
                // eslint-disable-next-line @typescript-eslint/naming-convention
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                name: 'read-only key',
                expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
                rights: AccessGroupRights.READ,
                allProjects: true,
            }),
        });
        expect(created.status).toBe(201);
        const { key } = (await created.json()) as CreatedPersonalApiKeyDto;

        const response = await requestTokenWithKey(key, missionUuid);

        expect(response.status).toBe(403);
    });

    test('should return 403 Forbidden for an action API key of the mission', async () => {
        const { writer, missionUuid } = await setup('token_action_key');
        const { apikey } = await createActionApiKey({
            missionUuid,
            userUuid: writer.uuid,
            rights: AccessGroupRights.READ,
        });

        const response = await requestTokenWithKey(apikey, missionUuid);

        expect(response.status).toBe(403);
    });

    test('should not accept a Lichtblick token as a login for other routes', async () => {
        const { reader, missionUuid } = await setup('token_scope');
        const token = await tokenOf(reader, missionUuid);

        const response = await fetch(`${DEFAULT_URL}/missions/${missionUuid}`, {
            headers: {
                ...getAuthHeaders(),
                cookie: `authtoken=${token}`,
            },
        });

        expect(response.status).toBe(401);
    });
});

describe('Lichtblick layout API', () => {
    setupDatabaseHooks();

    test('should return 401 Unauthorized without a token', async () => {
        const { projectUuid } = await setup('no_token');

        const response = await lichtblick(
            undefined,
            'GET',
            `workspaces/${projectUuid}/layouts?`,
        );

        expect(response.status).toBe(401);
    });

    test('should return 401 Unauthorized for a session token', async () => {
        const { reader, projectUuid } = await setup('session_token');
        const sessionToken = getAuthHeaders(reader).cookie.replace(
            'authtoken=',
            '',
        );

        const response = await lichtblick(
            sessionToken,
            'GET',
            `workspaces/${projectUuid}/layouts?`,
        );

        expect(response.status).toBe(401);
    });

    test('should let a writer share a layout that every reader then lists', async () => {
        const { writer, reader, missionUuid, projectUuid } =
            await setup('share');
        const writerToken = await tokenOf(writer, missionUuid);
        const readerToken = await tokenOf(reader, missionUuid);

        const shared = await share(writerToken, projectUuid);

        expect(shared.workspace).toBe(projectUuid);
        expect(shared.permission).toBe('ORG_WRITE');
        const [seenByReader] = await list(readerToken, projectUuid);
        expect(seenByReader.id).toBe(shared.id);
        expect(seenByReader.permission).toBe('ORG_READ');
        expect(seenByReader.data).toEqual(shared.data);
    });

    test('should return the same updatedAt in the save response and the list', async () => {
        const { writer, missionUuid, projectUuid } = await setup('updated_at');
        const token = await tokenOf(writer, missionUuid);
        const shared = await share(token, projectUuid);

        const response = await lichtblick(
            token,
            'PUT',
            `layouts/${shared.id}`,
            {
                data: { configById: { plot: {} }, layout: 'plot' },
            },
        );
        const updated = ((await response.json()) as { data: Layout }).data;

        expect(response.status).toBe(200);
        const [listed] = await list(token, projectUuid);
        expect(listed.updatedAt).toBe(updated.updatedAt);
        expect(listed.data).toEqual(updated.data);
    });

    test('should update the layout if Lichtblick shares the same layoutId again', async () => {
        const { writer, missionUuid, projectUuid } = await setup('idempotent');
        const token = await tokenOf(writer, missionUuid);
        const layoutId = randomUUID();
        const first = await share(
            token,
            projectUuid,
            layoutBody('First', layoutId),
        );

        const second = await share(
            token,
            projectUuid,
            layoutBody('Second', layoutId),
        );

        expect(second.id).toBe(first.id);
        const layouts = await list(token, projectUuid);
        expect(layouts.map((layout) => layout.name)).toEqual(['Second']);
    });

    test.each([
        ['share', 'POST'],
        ['change', 'PUT'],
        ['delete', 'DELETE'],
    ])(
        'should return 403 Forbidden if a reader tries to %s a layout',
        async (_, method) => {
            const { writer, reader, missionUuid, projectUuid } = await setup(
                `reader_${method}`,
            );
            const shared = await share(
                await tokenOf(writer, missionUuid),
                projectUuid,
            );
            const readerToken = await tokenOf(reader, missionUuid);
            const path = {
                POST: `workspaces/${projectUuid}/layout`,
                PUT: `layouts/${shared.id}`,
                DELETE: `workspaces/${projectUuid}/layout/${shared.id}`,
            }[method];

            const body = {
                POST: layoutBody(),
                PUT: { name: 'Renamed by a reader', permission: 'ORG_WRITE' },
                DELETE: undefined,
            }[method];

            const response = await lichtblick(
                readerToken,
                method,
                path ?? '',
                body,
            );

            expect(response.status).toBe(403);
            const [unchanged] = await list(readerToken, projectUuid);
            expect(unchanged.name).toBe(shared.name);
        },
    );

    test('should return 403 Forbidden for a workspace the token is not for', async () => {
        const first = await setup('workspace_a');
        const second = await setup('workspace_b');
        const token = await tokenOf(first.owner, first.missionUuid);

        const response = await lichtblick(
            token,
            'GET',
            `workspaces/${second.projectUuid}/layouts?`,
        );

        expect(response.status).toBe(403);
    });

    test('should return 401 Unauthorized once the mission of the token moved to another project', async () => {
        const first = await setup('moved_from');
        const second = await setup('moved_to');
        const token = await tokenOf(first.owner, first.missionUuid);
        const moved = await fetch(
            `${DEFAULT_URL}/missions/${first.missionUuid}/move?projectUUID=${second.projectUuid}`,
            { method: 'POST', headers: getAuthHeaders(first.owner) },
        );
        expect(moved.status).toBeLessThan(300);

        const response = await lichtblick(
            token,
            'GET',
            `workspaces/${first.projectUuid}/layouts?`,
        );

        expect(response.status).toBe(401);
    });

    test('should return 404 Not Found when changing a layout of another project', async () => {
        const first = await setup('foreign_a');
        const second = await setup('foreign_b');
        const foreign = await share(
            await tokenOf(second.owner, second.missionUuid),
            second.projectUuid,
        );
        const token = await tokenOf(first.owner, first.missionUuid);

        const response = await lichtblick(
            token,
            'PUT',
            `layouts/${foreign.id}`,
            {
                name: 'Taken over',
            },
        );

        expect(response.status).toBe(404);
    });

    test('should report whether a deleted layout existed', async () => {
        const { writer, missionUuid, projectUuid } = await setup('delete');
        const token = await tokenOf(writer, missionUuid);
        const shared = await share(token, projectUuid);
        const path = `workspaces/${projectUuid}/layout/${shared.id}`;

        const first = await lichtblick(token, 'DELETE', path);
        const second = await lichtblick(token, 'DELETE', path);

        expect(((await first.json()) as { data: boolean }).data).toBe(true);
        expect(((await second.json()) as { data: boolean }).data).toBe(false);
        expect(await list(token, projectUuid)).toEqual([]);
    });

    test('should keep the stars of each user apart', async () => {
        const { writer, reader, missionUuid, projectUuid } =
            await setup('favorites');
        const writerToken = await tokenOf(writer, missionUuid);
        const readerToken = await tokenOf(reader, missionUuid);
        const shared = await share(writerToken, projectUuid);

        const starred = await lichtblick(
            readerToken,
            'PUT',
            `profile/favorite-layouts/${shared.id}`,
        );

        expect(starred.status).toBe(204);
        const favoritesOf = async (token: string): Promise<string[]> => {
            const response = await lichtblick(
                token,
                'GET',
                'profile/favorite-layouts?',
            );
            const body = (await response.json()) as {
                data: { favoriteLayouts: string[] };
            };
            return body.data.favoriteLayouts;
        };
        expect(await favoritesOf(readerToken)).toEqual([shared.id]);
        expect(await favoritesOf(writerToken)).toEqual([]);

        await lichtblick(
            readerToken,
            'DELETE',
            `profile/favorite-layouts/${shared.id}`,
        );
        expect(await favoritesOf(readerToken)).toEqual([]);
    });

    test('should list no extensions', async () => {
        const { reader, missionUuid, projectUuid } = await setup('extensions');
        const token = await tokenOf(reader, missionUuid);

        const response = await lichtblick(
            token,
            'GET',
            `workspaces/${projectUuid}/extensions?`,
        );

        expect(response.status).toBe(200);
        expect(((await response.json()) as { data: unknown[] }).data).toEqual(
            [],
        );
    });
});

const preflight = async (path: string, origin: string): Promise<Response> =>
    fetch(`${DEFAULT_URL}${path}`, {
        method: 'OPTIONS',
        headers: {
            Origin: origin,
            // eslint-disable-next-line @typescript-eslint/naming-convention
            'Access-Control-Request-Method': 'PUT',
            // eslint-disable-next-line @typescript-eslint/naming-convention
            'Access-Control-Request-Headers':
                'authorization,content-type,api-version',
        },
    });

describe('Lichtblick CORS', () => {
    test('should allow the Lichtblick origin to call the layout API', async () => {
        const response = await preflight(
            `/integrations/lichtblick/layouts/${randomUUID()}`,
            LICHTBLICK_ORIGIN,
        );

        expect(response.headers.get('access-control-allow-origin')).toBe(
            LICHTBLICK_ORIGIN,
        );
        expect(response.headers.get('access-control-allow-headers')).toContain(
            'authorization',
        );
        expect(response.headers.get('access-control-allow-credentials')).toBe(
            null,
        );
    });

    test('should not allow other origins to call the layout API', async () => {
        const response = await preflight(
            `/integrations/lichtblick/layouts/${randomUUID()}`,
            'https://evil.example.com',
        );

        expect(response.headers.get('access-control-allow-origin')).toBe(null);
    });

    test('should not allow the Lichtblick origin to call the rest of the API', async () => {
        const response = await preflight('/system/settings', LICHTBLICK_ORIGIN);

        expect(response.headers.get('access-control-allow-origin')).toBe(null);
    });
});
