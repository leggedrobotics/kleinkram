import { appVersion } from '@/app-version';
import { ActionsDto } from '@kleinkram/api-dto';
import { UserEntity } from '@kleinkram/backend-common';
import { AccessGroupRights, ActionState } from '@kleinkram/shared';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../auth/utilities';
import {
    createMissionUsingPost,
    createProjectUsingPost,
} from '../utils/api-calls';
import { createActionApiKey, setupDatabaseHooks } from '../utils/test-helpers';

const listActions = async (key: string, query = ''): Promise<ActionsDto> => {
    const response = await fetch(`${DEFAULT_URL}/actions?take=100${query}`, {
        headers: {
            // eslint-disable-next-line @typescript-eslint/naming-convention
            'x-api-key': key,
            // eslint-disable-next-line @typescript-eslint/naming-convention
            'kleinkram-client-version': appVersion,
        },
    });
    expect(response.status).toBe(200);
    return (await response.json()) as ActionsDto;
};

describe('Action key action list', () => {
    setupDatabaseHooks();

    let owner: UserEntity;
    let missionUuid: string;
    let otherMissionUuid: string;
    let key: string;

    beforeEach(async () => {
        ({ user: owner } = await generateAndFetchDatabaseUser(
            'internal',
            'user',
        ));
        const projectUuid = await createProjectUsingPost(
            {
                name: 'action_key_list_project',
                description: 'desc',
                requiredMetadataTypes: [],
            },
            owner,
        );
        const createMission = (name: string): Promise<string> =>
            createMissionUsingPost(
                {
                    name,
                    projectUUID: projectUuid,
                    metadata: {},
                    ignoreMissingMetadata: true,
                },
                owner,
            );
        missionUuid = await createMission('mission_of_the_key');
        otherMissionUuid = await createMission('other_mission');

        // the owner reaches both missions; this action runs in the other one
        await createActionApiKey({
            missionUuid: otherMissionUuid,
            userUuid: owner.uuid,
            rights: AccessGroupRights.READ,
            state: ActionState.DONE,
        });
        ({ apikey: key } = await createActionApiKey({
            missionUuid,
            userUuid: owner.uuid,
            rights: AccessGroupRights.READ,
        }));
    });

    test('should list only the actions of the key mission', async () => {
        const { data } = await listActions(key);

        expect(data.length).toBeGreaterThan(0);
        expect(
            data.every((action) => action.mission.uuid === missionUuid),
        ).toBe(true);
    });

    test('if the key asks for the actions of another mission its creator can read, should list none', async () => {
        const { data, count } = await listActions(
            key,
            `&missionUuid=${otherMissionUuid}`,
        );

        expect(data).toEqual([]);
        expect(count).toBe(0);
    });
});
