import { UserEntity } from '@kleinkram/backend-common';
import { AccessGroupRights } from '@kleinkram/shared';
import { DEFAULT_URL } from '../auth/utilities';
import {
    createActionUsingPost,
    createMissionUsingPost,
    createProjectUsingPost,
    getAuthHeaders,
} from '../utils/api-calls';
import {
    setupDatabaseHooks,
    setupTestEnvironment,
} from '../utils/test-helpers';

const namesOf = async (user: UserEntity, path: string): Promise<string[]> => {
    const response = await fetch(`${DEFAULT_URL}${path}`, {
        headers: getAuthHeaders(user),
    });
    expect(response.status).toBe(200);
    const { data } = (await response.json()) as { data: { name: string }[] };
    return data.map(({ name }) => name);
};

describe('Search terms with wildcard characters', () => {
    setupDatabaseHooks();

    test('should match an underscore literally in the mission search', async () => {
        const { user, projectUuid } = await setupTestEnvironment();
        for (const name of ['run_1', 'run-1']) {
            await createMissionUsingPost(
                {
                    name,
                    projectUUID: projectUuid,
                    metadata: {},
                    ignoreMissingMetadata: true,
                },
                user,
            );
        }

        expect(await namesOf(user, '/missions?search=run_1')).toEqual([
            'run_1',
        ]);
    });

    test('should match an underscore literally in the template search', async () => {
        const { user } = await setupTestEnvironment();
        for (const name of ['convert_bag', 'convert-bag']) {
            await createActionUsingPost(
                {
                    name,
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
        }

        expect(await namesOf(user, '/templates?search=convert_bag')).toEqual([
            'convert_bag',
        ]);
    });

    test('if a project name differs only at an underscore, should create the project', async () => {
        const { user } = await setupTestEnvironment();
        const create = (name: string): Promise<string> =>
            createProjectUsingPost(
                { name, description: 'desc', requiredMetadataTypes: [] },
                user,
            );
        await create('field-test');

        await expect(create('field_test')).resolves.toBeDefined();
    });
});
