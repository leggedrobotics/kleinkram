import {
    AccessGroupEntity,
    ProjectAccessEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import { AccessGroupRights, AccessGroupType } from '@kleinkram/shared';
import { IsNull } from 'typeorm';
import { createProjectUsingPost, HeaderCreator } from '../../utils/api-calls';
import { database } from '../../utils/database-utilities';
import { setupDatabaseHooks } from '../../utils/test-helpers';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../utilities';

/**
 * Every project keeps at least one access group with DELETE rights that do
 * not end. `POST /projects/:uuid/access` and `DELETE /access-groups/:uuid`
 * enforce this; `DELETE /access-groups/:uuid/projects/:projectUuid` must too.
 */

const request = (
    user: UserEntity,
    method: string,
    path: string,
    body?: unknown,
): Promise<Response> => {
    const headers = new HeaderCreator(user);
    headers.addHeader('Content-Type', 'application/json');
    return fetch(`${DEFAULT_URL}${path}`, {
        method,
        headers: headers.getHeaders(),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
};

const removeGroupFromProject = (
    user: UserEntity,
    groupUuid: string,
    projectUuid: string,
): Promise<Response> =>
    request(
        user,
        'DELETE',
        `/access-groups/${groupUuid}/projects/${projectUuid}`,
    );

const personalGroup = (user: UserEntity): Promise<AccessGroupEntity> =>
    database.getRepository(AccessGroupEntity).findOneOrFail({
        where: { name: user.name, type: AccessGroupType.PRIMARY },
    });

/** Groups with DELETE rights on the project that do not end. */
const permanentOwnerGroups = async (projectUuid: string): Promise<string[]> => {
    const access = await database.getRepository(ProjectAccessEntity).find({
        where: {
            project: { uuid: projectUuid },
            rights: AccessGroupRights.DELETE,
            expirationDate: IsNull(),
        },
        relations: { accessGroup: true },
    });
    return access.map((entry) => entry.accessGroup?.uuid ?? '');
};

/**
 * A project created by an internal user. The default access config gives
 * internal users only CREATE rights, so the creator's personal group is the
 * project's only owner. With `coOwner`, an external user's personal group
 * gets DELETE as well.
 */
const setupProject = async (
    withCoOwner: boolean,
): Promise<{
    owner: UserEntity;
    ownerGroup: AccessGroupEntity;
    coOwner: UserEntity;
    coOwnerGroup: AccessGroupEntity;
    projectUuid: string;
}> => {
    const { user: owner } = await generateAndFetchDatabaseUser(
        'internal',
        'user',
    );
    const { user: coOwner } = await generateAndFetchDatabaseUser(
        'external',
        'user',
    );
    const ownerGroup = await personalGroup(owner);
    const coOwnerGroup = await personalGroup(coOwner);
    const projectUuid = await createProjectUsingPost(
        {
            name: 'last_owner_project',
            description: 'Project for last owner removal tests',
            accessGroups: withCoOwner
                ? [
                      {
                          rights: AccessGroupRights.DELETE,
                          accessGroupUUID: coOwnerGroup.uuid,
                      },
                  ]
                : [],
        },
        owner,
    );
    return { owner, ownerGroup, coOwner, coOwnerGroup, projectUuid };
};

describe('Last Owner Group Removal', () => {
    setupDatabaseHooks();

    test('should refuse removing the only group with delete rights from a project', async () => {
        const { owner, ownerGroup, projectUuid } = await setupProject(false);
        expect(await permanentOwnerGroups(projectUuid)).toEqual([
            ownerGroup.uuid,
        ]);

        const response = await removeGroupFromProject(
            owner,
            ownerGroup.uuid,
            projectUuid,
        );

        expect(response.status).toBe(409);
        expect(await permanentOwnerGroups(projectUuid)).toEqual([
            ownerGroup.uuid,
        ]);
    });

    test('should refuse removing the last group with delete rights that do not end', async () => {
        const { owner, ownerGroup, coOwnerGroup, projectUuid } =
            await setupProject(true);
        // the co-owner's delete rights end: only the owner's group is permanent
        const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
        const update = await request(
            owner,
            'POST',
            `/projects/${projectUuid}/access`,
            [
                {
                    uuid: ownerGroup.uuid,
                    name: ownerGroup.name,
                    type: AccessGroupType.PRIMARY,
                    memberCount: 1,
                    rights: AccessGroupRights.DELETE,
                },
                {
                    uuid: coOwnerGroup.uuid,
                    name: coOwnerGroup.name,
                    type: AccessGroupType.PRIMARY,
                    memberCount: 1,
                    rights: AccessGroupRights.DELETE,
                    expirationDate: tomorrow.toISOString(),
                },
            ],
        );
        expect(update.status).toBe(201);
        expect(await permanentOwnerGroups(projectUuid)).toEqual([
            ownerGroup.uuid,
        ]);

        const response = await removeGroupFromProject(
            owner,
            ownerGroup.uuid,
            projectUuid,
        );

        expect(response.status).toBe(409);
        expect(await permanentOwnerGroups(projectUuid)).toEqual([
            ownerGroup.uuid,
        ]);
    });

    test('should keep one owner group if two owners remove each other at the same time', async () => {
        const { owner, ownerGroup, coOwner, coOwnerGroup, projectUuid } =
            await setupProject(true);
        const ownersBefore = await permanentOwnerGroups(projectUuid);
        expect(ownersBefore).toHaveLength(2);
        expect(ownersBefore).toEqual(
            expect.arrayContaining([ownerGroup.uuid, coOwnerGroup.uuid]),
        );

        const responses = await Promise.all([
            removeGroupFromProject(owner, coOwnerGroup.uuid, projectUuid),
            removeGroupFromProject(coOwner, ownerGroup.uuid, projectUuid),
        ]);

        const statuses = responses.map((response) => response.status);
        // one removal wins; the other is refused, by the last-owner check
        // (409) or because its caller lost delete rights first (403)
        expect(statuses.filter((status) => status === 200)).toHaveLength(1);
        expect([403, 409]).toContain(statuses.find((status) => status !== 200));
        expect(await permanentOwnerGroups(projectUuid)).toHaveLength(1);
    });

    test('should allow removing an owner group while another one remains', async () => {
        const { owner, coOwnerGroup, ownerGroup, projectUuid } =
            await setupProject(true);

        const response = await removeGroupFromProject(
            owner,
            coOwnerGroup.uuid,
            projectUuid,
        );

        expect(response.status).toBe(200);
        expect(await permanentOwnerGroups(projectUuid)).toEqual([
            ownerGroup.uuid,
        ]);
    });

    test('should return 403 if a user without delete rights removes a group', async () => {
        const { ownerGroup, projectUuid } = await setupProject(false);
        const { user: stranger } = await generateAndFetchDatabaseUser(
            'external',
            'user',
        );

        const response = await removeGroupFromProject(
            stranger,
            ownerGroup.uuid,
            projectUuid,
        );

        expect(response.status).toBe(403);
        expect(await permanentOwnerGroups(projectUuid)).toEqual([
            ownerGroup.uuid,
        ]);
    });
});
