import {
    GroupMembershipEntity,
    ProjectAccessEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import { AccessGroupRights } from '@kleinkram/shared';
import { IsNull, Not } from 'typeorm';
import {
    createAccessGroupUsingPost,
    createProjectUsingPost,
    HeaderCreator,
} from '../../utils/api-calls';
import { database } from '../../utils/database-utilities';
import { setupDatabaseHooks } from '../../utils/test-helpers';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../utilities';

/**
 * Soft-deleted memberships and project grants are invisible to the
 * service's existence checks, so they must not block adding the same
 * user or project again.
 */

const post = (
    user: UserEntity,
    path: string,
    body: unknown,
): Promise<Response> => {
    const headers = new HeaderCreator(user);
    headers.addHeader('Content-Type', 'application/json');
    return fetch(`${DEFAULT_URL}${path}`, {
        method: 'POST',
        headers: headers.getHeaders(),
        body: JSON.stringify(body),
    });
};

const setupGroup = async (): Promise<{
    creator: UserEntity;
    groupUuid: string;
}> => {
    const { user: creator } = await generateAndFetchDatabaseUser(
        'internal',
        'user',
    );
    const groupUuid = await createAccessGroupUsingPost(
        { name: 'soft_deleted_rows_group' },
        creator,
        [creator],
    );
    return { creator, groupUuid };
};

describe('Soft-Deleted Access Rows', () => {
    setupDatabaseHooks();

    test('should re-add a user whose membership was soft-deleted', async () => {
        const { creator, groupUuid } = await setupGroup();
        const { user: member } = await generateAndFetchDatabaseUser(
            'external',
            'user',
        );
        const path = `/access-groups/${groupUuid}/users`;

        const added = await post(creator, path, { userUuids: [member.uuid] });
        expect(added.status).toBe(201);
        const memberships = database.getRepository(GroupMembershipEntity);
        const membership = await memberships.findOneOrFail({
            where: {
                accessGroup: { uuid: groupUuid },
                user: { uuid: member.uuid },
            },
        });
        await memberships.softDelete({ uuid: membership.uuid });

        const response = await post(creator, path, {
            userUuids: [member.uuid],
        });

        expect(response.status).toBe(201);
        const where = {
            accessGroup: { uuid: groupUuid },
            user: { uuid: member.uuid },
        };
        expect(await memberships.count({ where })).toBe(1);
        expect(
            await memberships.count({
                where: { ...where, deletedAt: Not(IsNull()) },
                withDeleted: true,
            }),
        ).toBe(1);
    });

    test('should re-add a project whose access grant was soft-deleted', async () => {
        const { creator, groupUuid } = await setupGroup();
        const projectUuid = await createProjectUsingPost(
            {
                name: 'soft_deleted_rows_project',
                description: 'Project for soft-deleted access rows',
                requiredTags: [],
            },
            creator,
        );
        const path = `/access-groups/${groupUuid}/projects`;
        const body = {
            projects: [{ projectUuid, rights: AccessGroupRights.READ }],
        };

        const granted = await post(creator, path, body);
        expect(granted.status).toBe(201);
        const accesses = database.getRepository(ProjectAccessEntity);
        const access = await accesses.findOneOrFail({
            where: {
                accessGroup: { uuid: groupUuid },
                project: { uuid: projectUuid },
            },
        });
        await accesses.softDelete({ uuid: access.uuid });

        const response = await post(creator, path, body);

        expect(response.status).toBe(201);
        const where = {
            accessGroup: { uuid: groupUuid },
            project: { uuid: projectUuid },
        };
        const live = await accesses.find({ where });
        expect(live).toHaveLength(1);
        expect(live[0]?.rights).toBe(AccessGroupRights.READ);
        expect(
            await accesses.count({
                where: { ...where, deletedAt: Not(IsNull()) },
                withDeleted: true,
            }),
        ).toBe(1);
    });
});
