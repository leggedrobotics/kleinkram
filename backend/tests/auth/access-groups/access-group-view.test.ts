import type { AccessGroupDto } from '@kleinkram/api-dto';
import { AccessGroupEntity, UserEntity } from '@kleinkram/backend-common';
import {
    AccessGroupRights,
    AccessGroupType,
    PUBLIC_ACCESS_GROUP,
} from '@kleinkram/shared';
import {
    createAccessGroupUsingPost,
    createProjectUsingPost,
    HeaderCreator,
} from '../../utils/api-calls';
import { database } from '../../utils/database-utilities';
import { setupDatabaseHooks } from '../../utils/test-helpers';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../utilities';

const getGroup = async (
    uuid: string,
    user: UserEntity,
): Promise<{ status: number; body: AccessGroupDto }> => {
    const headers = new HeaderCreator(user);
    const response = await fetch(`${DEFAULT_URL}/access-groups/${uuid}`, {
        method: 'GET',
        headers: headers.getHeaders(),
    });
    return {
        status: response.status,
        body: (await response.json()) as AccessGroupDto,
    };
};

const statusOf = async (uuid: string, user: UserEntity): Promise<number> => {
    const { status } = await getGroup(uuid, user);
    return status;
};

const primaryGroupOf = async (user: UserEntity): Promise<string> => {
    const group = await database
        .getRepository(AccessGroupEntity)
        .findOneOrFail({
            where: {
                type: AccessGroupType.PRIMARY,
                memberships: { user: { uuid: user.uuid } },
            },
        });
    return group.uuid;
};

/**
 * GET /access-groups/:uuid for users who are neither members nor share a
 * project with the group. Whoever may list all groups (create rights) may
 * also open the groups that list shows.
 */
describe('Access Group View', () => {
    setupDatabaseHooks();

    test('if a user with create rights shares nothing with a group, should get 403', async () => {
        const { user: owner } = await generateAndFetchDatabaseUser(
            'internal',
            'user',
        );
        const { user: viewer } = await generateAndFetchDatabaseUser(
            'internal',
            'user',
        );
        const groupUuid = await createAccessGroupUsingPost(
            { name: 'view_not_a_member' },
            owner,
            [owner],
        );

        expect(await statusOf(groupUuid, viewer)).toBe(403);
        expect(await statusOf(await primaryGroupOf(owner), viewer)).toBe(403);
    });

    test('if a group has access to a project the user owns, should open it with the member count only', async () => {
        const { user: groupOwner } = await generateAndFetchDatabaseUser(
            'internal',
            'user',
        );
        const { user: projectOwner } = await generateAndFetchDatabaseUser(
            'internal',
            'user',
        );
        const groupUuid = await createAccessGroupUsingPost(
            { name: 'view_granted_group' },
            groupOwner,
            [groupOwner],
        );
        await createProjectUsingPost(
            {
                name: 'view_granted_project',
                description: 'grants the group',
                accessGroups: [
                    {
                        rights: AccessGroupRights.READ,
                        accessGroupUUID: groupUuid,
                    },
                ],
            },
            projectOwner,
        );

        const { status, body } = await getGroup(groupUuid, projectOwner);

        expect(status).toBe(200);
        expect(body.memberships).toEqual([]);
        expect(body.memberCount).toBe(1);
    });

    test('if a user without create rights still gets 403 for a group they are not a member of', async () => {
        const { user: owner } = await generateAndFetchDatabaseUser(
            'internal',
            'user',
        );
        const { user: external } = await generateAndFetchDatabaseUser(
            'external',
            'user',
        );
        const groupUuid = await createAccessGroupUsingPost(
            { name: 'view_external' },
            owner,
            [owner],
        );

        expect(await statusOf(groupUuid, external)).toBe(403);
        expect(await statusOf(await primaryGroupOf(owner), external)).toBe(403);
    });

    test('if a hidden group stays forbidden for a user with create rights', async () => {
        const { user: viewer } = await generateAndFetchDatabaseUser(
            'internal',
            'user',
        );

        expect(await statusOf(PUBLIC_ACCESS_GROUP.uuid, viewer)).toBe(403);
    });

    test('if a user with create rights gets 403 for a group that does not exist', async () => {
        const { user: viewer } = await generateAndFetchDatabaseUser(
            'internal',
            'user',
        );

        expect(
            await statusOf('11111111-2222-4333-8444-555555555555', viewer),
        ).toBe(403);
    });
    test('if a deleted project is left out of the group details', async () => {
        const { user: owner } = await generateAndFetchDatabaseUser(
            'internal',
            'user',
        );
        const { user: viewer } = await generateAndFetchDatabaseUser(
            'internal',
            'user',
        );
        const kept = await createProjectUsingPost(
            {
                name: 'view_kept',
                description: 'kept',
                requiredMetadataTypes: [],
            },
            owner,
        );
        const deleted = await createProjectUsingPost(
            {
                name: 'view_deleted',
                description: 'deleted',
                requiredMetadataTypes: [],
            },
            owner,
        );
        const deletion = await fetch(`${DEFAULT_URL}/projects/${deleted}`, {
            method: 'DELETE',
            headers: new HeaderCreator(owner).getHeaders(),
        });
        expect(deletion.status).toBeLessThan(300);

        const groupUuid = await primaryGroupOf(owner);
        for (const user of [owner, viewer]) {
            const { status, body } = await getGroup(groupUuid, user);
            expect(status).toBe(200);
            const projects = body.projectAccesses.map((access) => access.uuid);
            expect(projects).toContain(kept);
            expect(projects).not.toContain(deleted);
        }
    });
});
