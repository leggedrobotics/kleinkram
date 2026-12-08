import { UserEntity } from '@kleinkram/backend-common';
import { AccessGroupRights, TriggerType } from '@kleinkram/shared';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../auth/utilities';
import {
    createActionUsingPost,
    createMissionUsingPost,
    createProjectUsingPost,
    HeaderCreator,
} from '../utils/api-calls';
import { setupDatabaseHooks } from '../utils/test-helpers';

describe('Trigger List Paging', () => {
    setupDatabaseHooks();

    let user: UserEntity;
    let missionUuid: string;
    // newest first, the order of the list
    let triggerUuids: string[];

    const list = async (
        query: string,
    ): Promise<{ status: number; uuids: string[]; total: string | null }> => {
        const response = await fetch(`${DEFAULT_URL}/triggers${query}`, {
            headers: new HeaderCreator(user).getHeaders(),
        });
        const body = (await response.json()) as { uuid: string }[];
        return {
            status: response.status,
            uuids: response.ok ? body.map((trigger) => trigger.uuid) : [],
            total: response.headers.get('X-Total-Count'),
        };
    };

    beforeEach(async () => {
        ({ user } = await generateAndFetchDatabaseUser('internal', 'admin'));

        const projectUuid = await createProjectUsingPost(
            {
                name: 'test_project',
                description: 'desc',
                requiredMetadataTypes: [],
                accessGroups: [],
            },
            user,
        );
        missionUuid = await createMissionUsingPost(
            {
                name: 'test_mission',
                projectUUID: projectUuid,
                metadata: {},
                ignoreMissingMetadata: true,
            },
            user,
        );
        const templateUuid = await createActionUsingPost(
            {
                name: 'Test-Action',
                description: 'desc',
                accessRights: AccessGroupRights.READ,
                dockerImage: 'hello-world',
                maxRuntime: 10,
                cpuCores: 1,
                cpuMemory: 2,
                gpuMemory: 0,
            },
            user,
        );

        triggerUuids = [];
        for (const name of ['first', 'second', 'third']) {
            const headers = new HeaderCreator(user);
            headers.addHeader('Content-Type', 'application/json');
            const response = await fetch(`${DEFAULT_URL}/triggers`, {
                method: 'POST',
                headers: headers.getHeaders(),
                body: JSON.stringify({
                    name,
                    description: 'desc',
                    type: TriggerType.WEBHOOK,
                    missionUuid,
                    templateUuid,
                    config: {},
                }),
            });
            expect(response.status).toBe(201);
            const { uuid } = (await response.json()) as { uuid: string };
            triggerUuids.unshift(uuid);
        }
    });

    test('should list every trigger, newest first, if no take is given', async () => {
        const result = await list('');

        expect(result.status).toBe(200);
        expect(result.uuids).toEqual(triggerUuids);
        expect(result.total).toBe('3');
    });

    test('should return one page and the total if skip and take are given', async () => {
        const result = await list(`?missionUuid=${missionUuid}&skip=1&take=1`);

        expect(result.status).toBe(200);
        expect(result.uuids).toEqual([triggerUuids[1]]);
        expect(result.total).toBe('3');
    });

    test('should reject a negative take', async () => {
        const result = await list('?take=-1');

        expect(result.status).toBe(400);
    });
});
