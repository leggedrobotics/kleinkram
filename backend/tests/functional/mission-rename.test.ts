import { MissionEntity, UserEntity } from '@kleinkram/backend-common';
import { DEFAULT_URL } from '../auth/utilities';
import {
    createMissionUsingPost,
    createProjectUsingPost,
    getAuthHeaders,
} from '../utils/api-calls';
import { database } from '../utils/database-utilities';
import {
    setupDatabaseHooks,
    setupTestEnvironment,
} from '../utils/test-helpers';

const rename = async (
    user: UserEntity,
    missionUuid: string,
    name: string,
): Promise<number> => {
    const response = await fetch(
        `${DEFAULT_URL}/missions/${missionUuid}/name`,
        {
            method: 'PATCH',
            headers: {
                ...getAuthHeaders(user),
                // eslint-disable-next-line @typescript-eslint/naming-convention
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name }),
        },
    );
    return response.status;
};

const createMission = (
    user: UserEntity,
    projectUuid: string,
    name: string,
): Promise<string> =>
    createMissionUsingPost(
        {
            name,
            projectUUID: projectUuid,
            metadata: {},
            ignoreMissingMetadata: true,
        },
        user,
    );

describe('Mission rename', () => {
    setupDatabaseHooks();

    test('if only another project has a mission with the name, should rename the mission', async () => {
        const { user, projectUuid } = await setupTestEnvironment();
        const otherProjectUuid = await createProjectUsingPost(
            {
                name: 'other_project',
                description: 'desc',
                requiredMetadataTypes: [],
            },
            user,
        );
        await createMission(user, otherProjectUuid, 'shared_name');
        const missionUuid = await createMission(user, projectUuid, 'old_name');

        expect(await rename(user, missionUuid, 'shared_name')).toBe(200);
        const mission = await database
            .getRepository(MissionEntity)
            .findOneByOrFail({ uuid: missionUuid });
        expect(mission.name).toBe('shared_name');
    });

    test('if the project already has a mission with the name, should return 409', async () => {
        const { user, projectUuid } = await setupTestEnvironment();
        await createMission(user, projectUuid, 'taken_name');
        const missionUuid = await createMission(user, projectUuid, 'old_name');

        expect(await rename(user, missionUuid, 'taken_name')).toBe(409);
    });

    test('should treat an underscore in the name as a character', async () => {
        const { user, projectUuid } = await setupTestEnvironment();
        await createMission(user, projectUuid, 'run-1');
        const missionUuid = await createMission(user, projectUuid, 'old_name');

        expect(await rename(user, missionUuid, 'run_1')).toBe(200);
    });
});
