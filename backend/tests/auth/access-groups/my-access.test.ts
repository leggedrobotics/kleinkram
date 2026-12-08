import type { MyAccessDto } from '@kleinkram/api-dto';
import {
    AccessGroupEntity,
    GroupMembershipEntity,
    MissionAccessEntity,
    MissionEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import { AccessGroupRights, AccessGroupType } from '@kleinkram/shared';
import {
    createAccessGroupUsingPost,
    createMissionUsingPost,
    createProjectUsingPost,
    HeaderCreator,
} from '../../utils/api-calls';
import { database } from '../../utils/database-utilities';
import { setupDatabaseHooks } from '../../utils/test-helpers';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../utilities';

const getMyAccess = async (
    resource: 'projects' | 'missions',
    uuid: string,
    user: UserEntity,
): Promise<{ status: number; body: MyAccessDto }> => {
    const headers = new HeaderCreator(user);
    const response = await fetch(
        `${DEFAULT_URL}/${resource}/${uuid}/my-access`,
        {
            method: 'GET',
            headers: headers.getHeaders(),
        },
    );
    return {
        status: response.status,
        body: (await response.json()) as MyAccessDto,
    };
};

const primaryGroupOf = (user: UserEntity): Promise<AccessGroupEntity> =>
    database.getRepository(AccessGroupEntity).findOneOrFail({
        where: {
            type: AccessGroupType.PRIMARY,
            memberships: { user: { uuid: user.uuid } },
        },
    });

describe('Own access on projects and missions', () => {
    setupDatabaseHooks();

    test('should list every group that gives the user rights, highest first', async () => {
        const { user: creator } = await generateAndFetchDatabaseUser(
            'internal',
            'user',
        );
        const { user: member } = await generateAndFetchDatabaseUser(
            'external',
            'user',
        );
        const team = await createAccessGroupUsingPost(
            { name: 'my_access_team' },
            creator,
            [creator, member],
        );
        const memberGroup = await primaryGroupOf(member);
        const projectUuid = await createProjectUsingPost(
            {
                name: 'my_access_project',
                description: 'own access',
                accessGroups: [
                    { rights: AccessGroupRights.WRITE, accessGroupUUID: team },
                    {
                        rights: AccessGroupRights.READ,
                        accessGroupUUID: memberGroup.uuid,
                    },
                ],
            },
            creator,
        );

        const { status, body } = await getMyAccess(
            'projects',
            projectUuid,
            member,
        );

        expect(status).toBe(200);
        expect(body.rights).toBe(AccessGroupRights.WRITE);
        expect(body.isAdmin).toBe(false);
        expect(
            body.sources.map((source) => [
                source.accessGroupUuid,
                source.rights,
                source.scope,
            ]),
        ).toEqual([
            [team, AccessGroupRights.WRITE, 'project'],
            [memberGroup.uuid, AccessGroupRights.READ, 'project'],
        ]);
    });

    test('if a membership has expired, should leave out the grants of that group', async () => {
        const { user: creator } = await generateAndFetchDatabaseUser(
            'internal',
            'user',
        );
        const { user: member } = await generateAndFetchDatabaseUser(
            'external',
            'user',
        );
        const team = await createAccessGroupUsingPost(
            { name: 'my_access_expired' },
            creator,
            [creator, member],
        );
        const memberGroup = await primaryGroupOf(member);
        const projectUuid = await createProjectUsingPost(
            {
                name: 'my_access_expired_project',
                description: 'own access',
                accessGroups: [
                    { rights: AccessGroupRights.WRITE, accessGroupUUID: team },
                    {
                        rights: AccessGroupRights.READ,
                        accessGroupUUID: memberGroup.uuid,
                    },
                ],
            },
            creator,
        );
        const membershipRepository = database.getRepository(
            GroupMembershipEntity,
        );
        const membership = await membershipRepository.findOneOrFail({
            where: {
                accessGroup: { uuid: team },
                user: { uuid: member.uuid },
            },
        });
        // a full day: the column has no time zone and NOW() runs in UTC
        membership.expirationDate = new Date(Date.now() - 24 * 60 * 60 * 1000);
        await membershipRepository.save(membership);

        const { body } = await getMyAccess('projects', projectUuid, member);

        expect(body.rights).toBe(AccessGroupRights.READ);
        expect(body.sources.map((source) => source.accessGroupUuid)).toEqual([
            memberGroup.uuid,
        ]);
    });

    test('should add grants on the mission to those on its project', async () => {
        const { user: creator } = await generateAndFetchDatabaseUser(
            'internal',
            'user',
        );
        const { user: member } = await generateAndFetchDatabaseUser(
            'external',
            'user',
        );
        const team = await createAccessGroupUsingPost(
            { name: 'my_access_mission_team' },
            creator,
            [creator, member],
        );
        const memberGroup = await primaryGroupOf(member);
        const projectUuid = await createProjectUsingPost(
            {
                name: 'my_access_mission_project',
                description: 'own access',
                accessGroups: [
                    {
                        rights: AccessGroupRights.READ,
                        accessGroupUUID: memberGroup.uuid,
                    },
                ],
            },
            creator,
        );
        const missionUuid = await createMissionUsingPost(
            { name: 'my_access_mission', projectUUID: projectUuid },
            creator,
        );
        await database.getRepository(MissionAccessEntity).save({
            rights: AccessGroupRights.CREATE,
            accessGroup: { uuid: team },
            mission: { uuid: missionUuid } as MissionEntity,
        });

        const { status, body } = await getMyAccess(
            'missions',
            missionUuid,
            member,
        );

        expect(status).toBe(200);
        expect(body.rights).toBe(AccessGroupRights.CREATE);
        expect(
            body.sources.map((source) => [
                source.accessGroupUuid,
                source.scope,
            ]),
        ).toEqual([
            [team, 'mission'],
            [memberGroup.uuid, 'project'],
        ]);
    });

    test('if the user has no access to the project, should return 403', async () => {
        const { user: creator } = await generateAndFetchDatabaseUser(
            'internal',
            'user',
        );
        const { user: outsider } = await generateAndFetchDatabaseUser(
            'external',
            'user',
        );
        const projectUuid = await createProjectUsingPost(
            { name: 'my_access_private', description: 'own access' },
            creator,
        );

        const { status } = await getMyAccess('projects', projectUuid, outsider);

        expect(status).toBe(403);
    });
});
