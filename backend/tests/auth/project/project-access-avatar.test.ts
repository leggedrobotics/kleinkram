import { AccessGroupEntity, UserEntity } from '@kleinkram/backend-common';
import { AccessGroupRights, AccessGroupType } from '@kleinkram/shared';
import {
    createAccessGroupUsingPost,
    createProjectUsingPost,
    HeaderCreator,
} from '../../utils/api-calls';
import { database } from '../../utils/database-utilities';
import { setupDatabaseHooks } from '../../utils/test-helpers';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../utilities';

/**
 * The project's access list carries the profile picture of the user behind
 * a user's own (primary) group, for the Manage Access dialog.
 */

interface ProjectAccessEntry {
    uuid: string;
    type: AccessGroupType;
    avatarUrl?: string | null;
}

const personalGroup = (user: UserEntity): Promise<AccessGroupEntity> =>
    database.getRepository(AccessGroupEntity).findOneOrFail({
        where: { name: user.name, type: AccessGroupType.PRIMARY },
    });

describe('Project Access Avatar', () => {
    setupDatabaseHooks();

    test('should return the picture for users and none for groups', async () => {
        const { user: owner } = await generateAndFetchDatabaseUser(
            'internal',
            'user',
        );
        const { user: guest } = await generateAndFetchDatabaseUser(
            'external',
            'user',
        );
        const guestGroup = await personalGroup(guest);
        const customGroupUuid = await createAccessGroupUsingPost(
            { name: 'avatar_test_group' },
            owner,
            [],
        );
        const projectUuid = await createProjectUsingPost(
            {
                name: 'avatar_project',
                description: 'Project for avatar tests',
                accessGroups: [
                    {
                        rights: AccessGroupRights.READ,
                        accessGroupUUID: guestGroup.uuid,
                    },
                    {
                        rights: AccessGroupRights.READ,
                        accessGroupUUID: customGroupUuid,
                    },
                ],
            },
            owner,
        );
        const storedGuest = await database
            .getRepository(UserEntity)
            .findOneByOrFail({ uuid: guest.uuid });

        const response = await fetch(
            `${DEFAULT_URL}/projects/${projectUuid}/access`,
            { method: 'GET', headers: new HeaderCreator(owner).getHeaders() },
        );

        expect(response.status).toBe(200);
        const json = (await response.json()) as { data: ProjectAccessEntry[] };
        const byUuid = new Map(json.data.map((entry) => [entry.uuid, entry]));
        expect(storedGuest.avatarUrl).toBeTruthy();
        expect(byUuid.get(guestGroup.uuid)?.avatarUrl).toBe(
            storedGuest.avatarUrl,
        );
        expect(byUuid.get(customGroupUuid)?.avatarUrl).toBeNull();
    });
});
