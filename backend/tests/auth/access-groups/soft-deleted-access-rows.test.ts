import {
    AccessGroupEntity,
    GroupMembershipEntity,
    MissionAccessEntity,
    MissionAccessViewEntity,
    MissionEntity,
    ProjectAccessEntity,
    ProjectAccessViewEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import { AccessGroupRights } from '@kleinkram/shared';
import { IsNull, Not } from 'typeorm';
import {
    createAccessGroupUsingPost,
    createMissionUsingPost,
    createProjectUsingPost,
    HeaderCreator,
} from '../../utils/api-calls';
import { database } from '../../utils/database-utilities';
import { setupDatabaseHooks } from '../../utils/test-helpers';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../utilities';

/**
 * Soft-deleted memberships and grants are invisible to the service's
 * existence checks, so they must not block adding the same user or project
 * again. They must not give rights or show up in the group either.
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

const get = (user: UserEntity, path: string): Promise<Response> =>
    fetch(`${DEFAULT_URL}${path}`, {
        headers: new HeaderCreator(user).getHeaders(),
    });

const projectRights = async (
    projectUuid: string,
    userUuid: string,
): Promise<AccessGroupRights | undefined> => {
    const row = await database
        .getRepository(ProjectAccessViewEntity)
        .findOne({ where: { projectUuid, userUuid } });
    return row?.rights;
};

const missionRights = async (
    missionUuid: string,
    userUuid: string,
): Promise<AccessGroupRights | undefined> => {
    const row = await database
        .getRepository(MissionAccessViewEntity)
        .findOne({ where: { missionUuid, userUuid } });
    return row?.rights;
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

/** `creator` owns the project; `member` gets rights only through the group. */
const setupGrant = async (
    rights: AccessGroupRights,
): Promise<{
    creator: UserEntity;
    member: UserEntity;
    groupUuid: string;
    projectUuid: string;
}> => {
    const { creator, groupUuid } = await setupGroup();
    const { user: member } = await generateAndFetchDatabaseUser(
        'external',
        'user',
    );
    const added = await post(creator, `/access-groups/${groupUuid}/users`, {
        userUuids: [member.uuid],
    });
    expect(added.status).toBe(201);
    const projectUuid = await createProjectUsingPost(
        {
            name: 'soft_deleted_rights_project',
            description: 'Project for soft-deleted access rows',
            requiredTags: [],
        },
        creator,
    );
    const granted = await post(
        creator,
        `/access-groups/${groupUuid}/projects`,
        { projects: [{ projectUuid, rights }] },
    );
    expect(granted.status).toBe(201);
    return { creator, member, groupUuid, projectUuid };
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

    test('should give the rights of a re-added grant, not of the soft-deleted one', async () => {
        const { creator, member, groupUuid, projectUuid } = await setupGrant(
            AccessGroupRights.DELETE,
        );
        expect(await projectRights(projectUuid, member.uuid)).toBe(
            AccessGroupRights.DELETE,
        );
        const accesses = database.getRepository(ProjectAccessEntity);
        const access = await accesses.findOneOrFail({
            where: {
                accessGroup: { uuid: groupUuid },
                project: { uuid: projectUuid },
            },
        });
        await accesses.softDelete({ uuid: access.uuid });
        expect(await projectRights(projectUuid, member.uuid)).toBeUndefined();

        const response = await post(
            creator,
            `/access-groups/${groupUuid}/projects`,
            { projects: [{ projectUuid, rights: AccessGroupRights.READ }] },
        );

        expect(response.status).toBe(201);
        expect(await projectRights(projectUuid, member.uuid)).toBe(
            AccessGroupRights.READ,
        );
    });

    test('should give no rights through a soft-deleted membership or group', async () => {
        const { creator, member, groupUuid, projectUuid } = await setupGrant(
            AccessGroupRights.WRITE,
        );
        const missionUuid = await createMissionUsingPost(
            { name: 'soft_deleted_rights_mission', projectUUID: projectUuid },
            creator,
        );
        await database.getRepository(MissionAccessEntity).insert({
            accessGroup: { uuid: groupUuid },
            mission: { uuid: missionUuid } as MissionEntity,
            rights: AccessGroupRights.WRITE,
        });
        expect(await projectRights(projectUuid, member.uuid)).toBe(
            AccessGroupRights.WRITE,
        );
        expect(await missionRights(missionUuid, member.uuid)).toBe(
            AccessGroupRights.WRITE,
        );

        const memberships = database.getRepository(GroupMembershipEntity);
        const membership = await memberships.findOneOrFail({
            where: {
                accessGroup: { uuid: groupUuid },
                user: { uuid: member.uuid },
            },
        });
        await memberships.softDelete({ uuid: membership.uuid });

        expect(await projectRights(projectUuid, member.uuid)).toBeUndefined();
        expect(await missionRights(missionUuid, member.uuid)).toBeUndefined();

        await memberships.restore({ uuid: membership.uuid });
        await database
            .getRepository(AccessGroupEntity)
            .softDelete({ uuid: groupUuid });

        expect(await projectRights(projectUuid, member.uuid)).toBeUndefined();
        expect(await missionRights(missionUuid, member.uuid)).toBeUndefined();
    });

    test('should leave soft-deleted memberships and grants out of the group details', async () => {
        const { creator, member, groupUuid, projectUuid } = await setupGrant(
            AccessGroupRights.READ,
        );
        const memberships = database.getRepository(GroupMembershipEntity);
        const membership = await memberships.findOneOrFail({
            where: {
                accessGroup: { uuid: groupUuid },
                user: { uuid: member.uuid },
            },
        });
        await memberships.softDelete({ uuid: membership.uuid });
        const accesses = database.getRepository(ProjectAccessEntity);
        const access = await accesses.findOneOrFail({
            where: {
                accessGroup: { uuid: groupUuid },
                project: { uuid: projectUuid },
            },
        });
        await accesses.softDelete({ uuid: access.uuid });
        const readded = await post(
            creator,
            `/access-groups/${groupUuid}/users`,
            { userUuids: [member.uuid] },
        );
        expect(readded.status).toBe(201);

        const response = await get(creator, `/access-groups/${groupUuid}`);

        expect(response.status).toBe(200);
        const group = (await response.json()) as {
            memberships: { uuid: string; user: { uuid: string } }[];
            projectAccesses: { uuid: string }[];
        };
        const memberEntries = group.memberships.filter(
            (entry) => entry.user.uuid === member.uuid,
        );
        expect(memberEntries).toHaveLength(1);
        expect(memberEntries[0]?.uuid).not.toBe(membership.uuid);
        expect(group.projectAccesses).toHaveLength(0);
    });
});
