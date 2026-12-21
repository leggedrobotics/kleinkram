import { appVersion } from '@/app-version';
import { UserEntity } from '@kleinkram/backend-common';
import {
    AccessGroupRights,
    ActionState,
    TemplateVisibility,
    TriggerType,
} from '@kleinkram/shared';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../auth/utilities';
import {
    createActionUsingPost,
    createMissionUsingPost,
    createProjectUsingPost,
    getAuthHeaders,
} from '../utils/api-calls';
import {
    createActionApiKey,
    createMockWorker,
    setupDatabaseHooks,
} from '../utils/test-helpers';

const keyHeaders = (key: string): Record<string, string> => ({
    // eslint-disable-next-line @typescript-eslint/naming-convention
    'x-api-key': key,
    // eslint-disable-next-line @typescript-eslint/naming-convention
    'kleinkram-client-version': appVersion,
    // eslint-disable-next-line @typescript-eslint/naming-convention
    'Content-Type': 'application/json',
});

const sessionHeaders = (user: UserEntity): Record<string, string> => ({
    ...getAuthHeaders(user),
    // eslint-disable-next-line @typescript-eslint/naming-convention
    'Content-Type': 'application/json',
});

const template = (
    name: string,
    visibility: TemplateVisibility,
): Parameters<typeof createActionUsingPost>[0] => ({
    name,
    description: 'desc',
    accessRights: AccessGroupRights.READ,
    dockerImage: 'hello-world',
    maxRuntime: 10,
    cpuCores: 1,
    cpuMemory: 2,
    gpuMemory: 0,
    visibility,
});

/**
 * The action key of an admin's action reaches the action's mission with the
 * key's rights and otherwise what the admin's groups reach, never everything.
 */
describe('Action keys of admins', () => {
    setupDatabaseHooks();

    let admin: UserEntity;
    let owner: UserEntity;
    let missionUuid: string;
    let otherMissionUuid: string;
    let hiddenTemplateUuid: string;
    let key: string;

    beforeEach(async () => {
        ({ user: admin } = await generateAndFetchDatabaseUser(
            'external',
            'admin',
        ));
        ({ user: owner } = await generateAndFetchDatabaseUser(
            'internal',
            'user',
        ));

        // the owner's project, which none of the admin's groups can access
        const projectUuid = await createProjectUsingPost(
            {
                name: 'owner_project',
                description: 'desc',
                requiredMetadataTypes: [],
                accessGroups: [],
            },
            owner,
        );
        missionUuid = await createMissionUsingPost(
            {
                name: 'mission_of_the_action',
                projectUUID: projectUuid,
                metadata: {},
                ignoreMissingMetadata: true,
            },
            owner,
        );
        otherMissionUuid = await createMissionUsingPost(
            {
                name: 'other_mission',
                projectUUID: projectUuid,
                metadata: {},
                ignoreMissingMetadata: true,
            },
            owner,
        );
        hiddenTemplateUuid = await createActionUsingPost(
            template('Owner-Only', TemplateVisibility.OWNER),
            owner,
        );
        // an action of the owner in the other mission
        await createActionApiKey({
            missionUuid: otherMissionUuid,
            userUuid: owner.uuid,
            rights: AccessGroupRights.READ,
            state: ActionState.DONE,
        });

        // the admin launched an action on the owner's mission
        ({ apikey: key } = await createActionApiKey({
            missionUuid,
            userUuid: admin.uuid,
            rights: AccessGroupRights.WRITE,
        }));
    });

    const createTrigger = (
        headers: Record<string, string>,
        body: Record<string, unknown>,
    ): Promise<Response> =>
        fetch(`${DEFAULT_URL}/triggers`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
                name: `trigger-${crypto.randomUUID().slice(0, 8)}`,
                description: 'desc',
                type: TriggerType.WEBHOOK,
                missionUuid,
                config: {},
                ...body,
            }),
        });

    test('if an admin action key creates a trigger on a template hidden from the admin, it gets 404', async () => {
        const response = await createTrigger(keyHeaders(key), {
            templateUuid: hiddenTemplateUuid,
        });
        expect(response.status).toBe(404);
    });

    test('if an admin action key waits for a hidden upstream template, it gets 404', async () => {
        const visibleTemplateUuid = await createActionUsingPost(
            template('Visible', TemplateVisibility.EVERYONE),
            owner,
        );
        const response = await createTrigger(keyHeaders(key), {
            templateUuid: visibleTemplateUuid,
            type: TriggerType.ACTION_COMPLETED,
            config: {
                upstreamTemplateUuid: hiddenTemplateUuid,
                states: [ActionState.DONE],
            },
        });
        expect(response.status).toBe(404);
    });

    test('if an admin action key moves a trigger to a hidden template, it gets 404', async () => {
        const visibleTemplateUuid = await createActionUsingPost(
            template('Visible', TemplateVisibility.EVERYONE),
            owner,
        );
        const created = await createTrigger(keyHeaders(key), {
            templateUuid: visibleTemplateUuid,
        });
        expect(created.status).toBe(201);
        const { uuid } = (await created.json()) as { uuid: string };

        const response = await fetch(`${DEFAULT_URL}/triggers/${uuid}`, {
            method: 'PATCH',
            headers: keyHeaders(key),
            body: JSON.stringify({ templateUuid: hiddenTemplateUuid }),
        });
        expect(response.status).toBe(404);
    });

    test('should let the admin create the same trigger when signed in', async () => {
        const response = await createTrigger(sessionHeaders(admin), {
            templateUuid: hiddenTemplateUuid,
        });
        expect(response.status).toBe(201);
    });

    describe('with a trigger the admin created on a hidden template', () => {
        let triggerUuid: string;

        beforeEach(async () => {
            const created = await createTrigger(sessionHeaders(admin), {
                templateUuid: hiddenTemplateUuid,
            });
            expect(created.status).toBe(201);
            ({ uuid: triggerUuid } = (await created.json()) as {
                uuid: string;
            });
        });

        const patchTrigger = (
            body: Record<string, unknown>,
        ): Promise<Response> =>
            fetch(`${DEFAULT_URL}/triggers/${triggerUuid}`, {
                method: 'PATCH',
                headers: keyHeaders(key),
                body: JSON.stringify(body),
            });

        test('if an admin action key changes how the trigger starts, it gets 404', async () => {
            const response = await patchTrigger({
                type: TriggerType.TIME,
                config: { cron: '0 * * * *' },
            });
            expect(response.status).toBe(404);
        });

        test('should let an admin action key rename the trigger', async () => {
            const response = await patchTrigger({ name: 'renamed-trigger' });
            expect(response.status).toBe(200);
        });

        test('should fire the webhook as the admin when the call carries an action key', async () => {
            await createMockWorker();
            const response = await fetch(
                `${DEFAULT_URL}/hooks/actions/${triggerUuid}`,
                { method: 'POST', headers: keyHeaders(key), body: '{}' },
            );
            expect(response.status).toBe(201);
        });
    });

    test('should list only the actions of the key mission for an admin action key', async () => {
        const response = await fetch(`${DEFAULT_URL}/actions?take=100`, {
            headers: keyHeaders(key),
        });
        expect(response.status).toBe(200);
        const body = (await response.json()) as {
            data: { mission: { uuid: string } }[];
        };
        expect(body.data.length).toBeGreaterThan(0);
        for (const action of body.data) {
            expect(action.mission.uuid).toBe(missionUuid);
        }
    });

    test('should let an admin action key read its mission when the admin has no group access to it', async () => {
        const files = await fetch(
            `${DEFAULT_URL}/files?missionUuids=${missionUuid}&take=10`,
            { headers: keyHeaders(key) },
        );
        expect(files.status).toBe(200);

        const missions = await fetch(`${DEFAULT_URL}/missions?take=10`, {
            headers: keyHeaders(key),
        });
        expect(missions.status).toBe(200);
        const body = (await missions.json()) as { data: { uuid: string }[] };
        expect(body.data.map((mission) => mission.uuid)).toEqual([missionUuid]);
    });
});
