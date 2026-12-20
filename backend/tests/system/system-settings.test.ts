import {
    AccessGroupEntity,
    MissionAccessEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import { AccessGroupRights, PreviewViewers } from '@kleinkram/shared';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../auth/utilities';
import {
    createMissionUsingPost,
    createProjectUsingPost,
    getAuthHeaders,
} from '../utils/api-calls';
import { database } from '../utils/database-utilities';
import { setupDatabaseHooks } from '../utils/test-helpers';

interface Settings {
    foxglovePreviewEnabled: boolean;
    previewViewers: PreviewViewers;
    lichtblickUrl: string;
    dockerHubNamespace: string;
}

// the API reads the same .env as the tests
const LICHTBLICK_URL = (process.env.LICHTBLICK_URL ?? '').replace(/\/+$/, '');

const getSettings = async (user: UserEntity): Promise<Response> =>
    fetch(`${DEFAULT_URL}/system/settings`, {
        method: 'GET',
        headers: getAuthHeaders(user),
    });

const putSettings = async (
    user: UserEntity,
    body: unknown,
): Promise<Response> =>
    fetch(`${DEFAULT_URL}/system/settings`, {
        method: 'PUT',
        headers: {
            ...getAuthHeaders(user),
            // eslint-disable-next-line @typescript-eslint/naming-convention
            'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
    });

describe('System Settings', () => {
    setupDatabaseHooks();

    test('should enable the Foxglove preview by default', async () => {
        const { user } = await generateAndFetchDatabaseUser('external', 'user');

        const response = await getSettings(user);

        expect(response.status).toBe(200);
        expect((await response.json()) as Settings).toEqual({
            foxglovePreviewEnabled: true,
            previewViewers: PreviewViewers.BOTH,
            lichtblickUrl: LICHTBLICK_URL,
            dockerHubNamespace: '',
        });
    });

    test('should return 401 Unauthorized without a login', async () => {
        const response = await fetch(`${DEFAULT_URL}/system/settings`, {
            headers: getAuthHeaders(),
        });

        expect(response.status).toBe(401);
    });

    test('should let an admin turn the Foxglove preview off for everyone', async () => {
        const { user: admin } = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        );
        const { user } = await generateAndFetchDatabaseUser('external', 'user');

        const response = await putSettings(admin, {
            foxglovePreviewEnabled: false,
        });

        expect(response.status).toBe(200);
        expect((await response.json()) as Settings).toEqual({
            foxglovePreviewEnabled: false,
            previewViewers: PreviewViewers.BOTH,
            lichtblickUrl: LICHTBLICK_URL,
            dockerHubNamespace: '',
        });
        const seenByUser = await getSettings(user);
        expect((await seenByUser.json()) as Settings).toEqual({
            foxglovePreviewEnabled: false,
            previewViewers: PreviewViewers.BOTH,
            lichtblickUrl: LICHTBLICK_URL,
            dockerHubNamespace: '',
        });
    });

    test.each([
        ['an internal user', 'internal'],
        ['an external user', 'external'],
    ] as const)(
        'should return 403 Forbidden if %s changes the settings',
        async (_, kind) => {
            const { user } = await generateAndFetchDatabaseUser(kind, 'user');

            const response = await putSettings(user, {
                foxglovePreviewEnabled: false,
            });

            expect(response.status).toBe(403);
            const after = await getSettings(user);
            expect((await after.json()) as Settings).toEqual({
                foxglovePreviewEnabled: true,
                previewViewers: PreviewViewers.BOTH,
                lichtblickUrl: LICHTBLICK_URL,
                dockerHubNamespace: '',
            });
        },
    );

    test('should return 400 Bad Request for a value that is not a boolean', async () => {
        const { user: admin } = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        );

        const response = await putSettings(admin, {
            foxglovePreviewEnabled: 'false',
        });

        expect(response.status).toBe(400);
        const after = await getSettings(admin);
        expect((await after.json()) as Settings).toEqual({
            foxglovePreviewEnabled: true,
            previewViewers: PreviewViewers.BOTH,
            lichtblickUrl: LICHTBLICK_URL,
            dockerHubNamespace: '',
        });
    });

    test('should not let an admin change the Docker Hub namespace', async () => {
        const { user: admin } = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        );

        await putSettings(admin, { dockerHubNamespace: 'evil' });

        const after = await getSettings(admin);
        expect((await after.json()) as Settings).toEqual({
            foxglovePreviewEnabled: true,
            previewViewers: PreviewViewers.BOTH,
            lichtblickUrl: LICHTBLICK_URL,
            dockerHubNamespace: '',
        });
    });

    test('should let an admin choose the preview viewers', async () => {
        const { user: admin } = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        );
        const { user } = await generateAndFetchDatabaseUser('external', 'user');

        const response = await putSettings(admin, {
            previewViewers: PreviewViewers.LICHTBLICK,
        });

        expect(response.status).toBe(200);
        const seenByUserResponse = await getSettings(user);
        const seenByUser = (await seenByUserResponse.json()) as Settings;
        expect(seenByUser.previewViewers).toBe(PreviewViewers.LICHTBLICK);
    });

    test('should return 400 Bad Request for an unknown preview viewer', async () => {
        const { user: admin } = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        );

        const response = await putSettings(admin, {
            previewViewers: 'GRAFANA',
        });

        expect(response.status).toBe(400);
        const afterResponse = await getSettings(admin);
        const after = (await afterResponse.json()) as Settings;
        expect(after.previewViewers).toBe(PreviewViewers.BOTH);
    });

    test('should not let an admin change the Lichtblick address', async () => {
        const { user: admin } = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        );

        const response = await putSettings(admin, {
            lichtblickUrl: 'https://evil.example.com',
        });

        expect(response.status).toBe(400);
        const afterResponse = await getSettings(admin);
        const after = (await afterResponse.json()) as Settings;
        expect(after.lichtblickUrl).toBe(LICHTBLICK_URL);
    });

    test('should return 400 Bad Request for null', async () => {
        const { user: admin } = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        );

        const response = await putSettings(admin, {
            foxglovePreviewEnabled: null,
        });

        expect(response.status).toBe(400);
    });
});

const getProject = async (
    user: UserEntity,
    projectUuid: string,
): Promise<{ foxglovePreviewEnabled: boolean }> => {
    const response = await fetch(`${DEFAULT_URL}/projects/${projectUuid}`, {
        headers: getAuthHeaders(user),
    });
    expect(response.status).toBe(200);
    return (await response.json()) as { foxglovePreviewEnabled: boolean };
};

const isPreviewEnabled = async (
    user: UserEntity,
    projectUuid: string,
): Promise<boolean> => {
    const project = await getProject(user, projectUuid);
    return project.foxglovePreviewEnabled;
};

const putProject = async (
    user: UserEntity,
    projectUuid: string,
    body: unknown,
): Promise<Response> =>
    fetch(`${DEFAULT_URL}/projects/${projectUuid}`, {
        method: 'PUT',
        headers: {
            ...getAuthHeaders(user),
            // eslint-disable-next-line @typescript-eslint/naming-convention
            'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
    });

describe('Project Foxglove Preview Setting', () => {
    setupDatabaseHooks();

    test('should enable the preview for a new project and let its editors turn it off', async () => {
        const { user } = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        );
        const projectUuid = await createProjectUsingPost(
            {
                name: `foxglove_preview_${String(Date.now())}`,
                description: 'Test project',
            },
            user,
        );
        expect(await isPreviewEnabled(user, projectUuid)).toBe(true);

        const response = await fetch(`${DEFAULT_URL}/projects/${projectUuid}`, {
            method: 'PUT',
            headers: {
                ...getAuthHeaders(user),
                // eslint-disable-next-line @typescript-eslint/naming-convention
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                name: `foxglove_preview_${String(Date.now())}`,
                description: 'Test project',
                foxglovePreviewEnabled: false,
            }),
        });

        expect(response.status).toBe(200);
        expect(await isPreviewEnabled(user, projectUuid)).toBe(false);
    });

    test('should keep the preview setting when an update leaves it out', async () => {
        const { user } = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        );
        const name = `foxglove_preview_${String(Date.now())}`;
        const projectUuid = await createProjectUsingPost(
            {
                name,
                description: 'Test project',
                foxglovePreviewEnabled: false,
            },
            user,
        );

        const response = await fetch(`${DEFAULT_URL}/projects/${projectUuid}`, {
            method: 'PUT',
            headers: {
                ...getAuthHeaders(user),
                // eslint-disable-next-line @typescript-eslint/naming-convention
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name, description: 'Changed' }),
        });

        expect(response.status).toBe(200);
        expect(await isPreviewEnabled(user, projectUuid)).toBe(false);
    });

    test.each([
        ['null', null],
        ['a string', 'false'],
    ])(
        'should return 400 Bad Request if an update sets the preview to %s',
        async (_, value) => {
            const { user } = await generateAndFetchDatabaseUser(
                'internal',
                'admin',
            );
            const name = `foxglove_preview_${String(Date.now())}`;
            const projectUuid = await createProjectUsingPost(
                { name, description: 'Test project' },
                user,
            );

            const response = await putProject(user, projectUuid, {
                name,
                description: 'Test project',
                foxglovePreviewEnabled: value,
            });

            expect(response.status).toBe(400);
            expect(await isPreviewEnabled(user, projectUuid)).toBe(true);
        },
    );

    test('should return the project switch with the mission to a user who may read only the mission', async () => {
        const { user: admin } = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        );
        const { user: reader } = await generateAndFetchDatabaseUser(
            'external',
            'user',
        );
        const name = `foxglove_preview_${String(Date.now())}`;
        const projectUuid = await createProjectUsingPost(
            {
                name,
                description: 'Test project',
                foxglovePreviewEnabled: false,
            },
            admin,
        );
        const missionUuid = await createMissionUsingPost(
            { name: 'mission_only', projectUUID: projectUuid, metadata: {} },
            admin,
        );
        const readerGroup = await database
            .getRepository(AccessGroupEntity)
            .findOneOrFail({ where: { name: reader.name } });
        await database.getRepository(MissionAccessEntity).save({
            rights: AccessGroupRights.READ,
            accessGroup: { uuid: readerGroup.uuid },
            mission: { uuid: missionUuid },
        });

        const projectResponse = await fetch(
            `${DEFAULT_URL}/projects/${projectUuid}`,
            { headers: getAuthHeaders(reader) },
        );
        const missionResponse = await fetch(
            `${DEFAULT_URL}/missions/${missionUuid}`,
            { headers: getAuthHeaders(reader) },
        );

        expect(projectResponse.status).toBe(403);
        expect(missionResponse.status).toBe(200);
        const mission = (await missionResponse.json()) as {
            project: { foxglovePreviewEnabled: boolean };
        };
        expect(mission.project.foxglovePreviewEnabled).toBe(false);
    });
});
