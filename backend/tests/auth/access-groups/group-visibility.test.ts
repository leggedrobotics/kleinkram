import { maskEmail } from '@/services/user.service';
import type {
    AccessGroupDto,
    AccessGroupsDto,
    ProjectAccessListDto,
    UserSearchResultsDto,
} from '@kleinkram/api-dto';
import {
    AccessGroupEntity,
    GroupMembershipEntity,
    ProjectEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import {
    AccessGroupRights,
    AccessGroupType,
    UserRole,
} from '@kleinkram/shared';
import {
    createAccessGroupUsingPost,
    createProjectUsingPost,
    HeaderCreator,
} from '../../utils/api-calls';
import {
    database,
    getUserFromDatabase,
    mockDatabaseUser,
} from '../../utils/database-utilities';
import { setupDatabaseHooks } from '../../utils/test-helpers';
import { DEFAULT_URL } from '../utilities';

const createUser = async (
    domain: 'leggedrobotics.com' | 'third-party.com',
): Promise<UserEntity> => {
    const id = crypto.randomUUID().slice(0, 8);
    const email = `vis${id}@${domain}`;
    const uuid = await mockDatabaseUser(email, `Visible ${id}`);
    const user = await getUserFromDatabase(uuid);
    // the email column is not selected by default
    user.email = email;
    return user;
};

const get = async <T>(requester: UserEntity, path: string): Promise<T> => {
    const headers = new HeaderCreator(requester);
    const response = await fetch(`${DEFAULT_URL}${path}`, {
        headers: headers.getHeaders(),
    });
    expect(response.status).toBe(200);
    return (await response.json()) as T;
};

const listGroups = (
    requester: UserEntity,
    search: string,
): Promise<AccessGroupsDto> =>
    get<AccessGroupsDto>(
        requester,
        `/access-groups?search=${encodeURIComponent(search)}&skip=0&take=50`,
    );

const primaryGroupOf = async (user: UserEntity): Promise<string> => {
    const group = await database
        .getRepository(AccessGroupEntity)
        .createQueryBuilder('accessGroup')
        .innerJoin('accessGroup.memberships', 'membership')
        .where('accessGroup.type = :type', { type: AccessGroupType.PRIMARY })
        .andWhere('membership.user = :userUuid', { userUuid: user.uuid })
        .getOneOrFail();
    return group.uuid;
};

describe('Access Group Visibility', () => {
    setupDatabaseHooks();

    test('if a user shares nothing with a custom group, should not list it', async () => {
        const viewer = await createUser('leggedrobotics.com');
        const creator = await createUser('leggedrobotics.com');
        const tag = crypto.randomUUID().slice(0, 8);
        const foreign = await createAccessGroupUsingPost(
            { name: `vis_foreign_${tag}` },
            creator,
            [creator],
        );

        const { data } = await listGroups(viewer, tag);

        expect(data.map((group) => group.uuid)).not.toContain(foreign);
    });

    test('should list a group with access to a project the user owns, with its member count only', async () => {
        const owner = await createUser('leggedrobotics.com');
        const groupCreator = await createUser('leggedrobotics.com');
        const outsider = await createUser('third-party.com');
        const tag = crypto.randomUUID().slice(0, 8);
        const groupUuid = await createAccessGroupUsingPost(
            { name: `vis_granted_${tag}` },
            groupCreator,
            [groupCreator, outsider],
        );
        await createProjectUsingPost(
            {
                name: `vis_project_${tag}`,
                description: 'owned project',
                accessGroups: [
                    {
                        rights: AccessGroupRights.READ,
                        accessGroupUUID: groupUuid,
                    },
                ],
            },
            owner,
        );

        const { data } = await listGroups(owner, tag);
        const detail = await get<AccessGroupDto>(
            owner,
            `/access-groups/${groupUuid}`,
        );

        const listed = data.find((group) => group.uuid === groupUuid);
        expect(listed?.memberCount).toBe(2);
        expect(listed?.memberships).toEqual([]);
        expect(detail.memberCount).toBe(2);
        expect(detail.memberships).toEqual([]);
    });

    test('should list the members of a group to its members', async () => {
        const creator = await createUser('leggedrobotics.com');
        const member = await createUser('leggedrobotics.com');
        const tag = crypto.randomUUID().slice(0, 8);
        const groupUuid = await createAccessGroupUsingPost(
            { name: `vis_own_${tag}` },
            creator,
            [creator, member],
        );

        const { data } = await listGroups(member, tag);

        const listed = data.find((group) => group.uuid === groupUuid);
        expect(listed?.memberships).toHaveLength(2);
        expect(listed?.memberCount).toBe(2);
    });

    test('should let an admin list every group with its members', async () => {
        const admin = await createUser('leggedrobotics.com');
        await database
            .getRepository(UserEntity)
            .update({ uuid: admin.uuid }, { role: UserRole.ADMIN });
        const creator = await createUser('leggedrobotics.com');
        const tag = crypto.randomUUID().slice(0, 8);
        const groupUuid = await createAccessGroupUsingPost(
            { name: `vis_admin_${tag}` },
            creator,
            [creator],
        );

        const { data } = await listGroups(admin, tag);

        const listed = data.find((group) => group.uuid === groupUuid);
        expect(listed?.memberships).toHaveLength(1);
    });

    test('should show a project owner the email of every user granted directly', async () => {
        const owner = await createUser('leggedrobotics.com');
        const writer = await createUser('leggedrobotics.com');
        const guest = await createUser('third-party.com');
        const projectUuid = await createProjectUsingPost(
            {
                name: `vis_emails_${crypto.randomUUID().slice(0, 8)}`,
                description: 'direct grants',
                accessGroups: [
                    {
                        rights: AccessGroupRights.WRITE,
                        accessGroupUUID: await primaryGroupOf(writer),
                    },
                    {
                        rights: AccessGroupRights.READ,
                        accessGroupUUID: await primaryGroupOf(guest),
                    },
                ],
            },
            owner,
        );
        const guestGroup = await primaryGroupOf(guest);

        const asOwner = await get<ProjectAccessListDto>(
            owner,
            `/projects/${projectUuid}/access`,
        );
        const asWriter = await get<ProjectAccessListDto>(
            writer,
            `/projects/${projectUuid}/access`,
        );

        expect(
            asOwner.data.find((grant) => grant.uuid === guestGroup)?.email,
        ).toBe(guest.email);
        // Write rights manage nobody; the guest shares no affiliation group
        expect(
            asWriter.data.find((grant) => grant.uuid === guestGroup)?.email,
        ).toBe(maskEmail(guest.email ?? null));
    });

    test('should show a group editor the email of its members in the user search', async () => {
        const editor = await createUser('leggedrobotics.com');
        const member = await createUser('third-party.com');
        const groupUuid = await createAccessGroupUsingPost(
            { name: `vis_editor_${crypto.randomUUID().slice(0, 8)}` },
            editor,
            [editor, member],
        );
        const editorMembership = await database
            .getRepository(GroupMembershipEntity)
            .findOneOrFail({
                where: {
                    accessGroup: { uuid: groupUuid },
                    user: { uuid: editor.uuid },
                },
            });
        expect(editorMembership.canEditGroup).toBe(true);

        const { users } = await get<UserSearchResultsDto>(
            editor,
            `/users/search?search=${encodeURIComponent(member.name)}`,
        );

        expect(users.find((user) => user.uuid === member.uuid)?.email).toBe(
            member.email,
        );
    });

    test('if the managed project is deleted, should not find its direct users by name', async () => {
        const owner = await createUser('leggedrobotics.com');
        const guest = await createUser('third-party.com');
        const projectUuid = await createProjectUsingPost(
            {
                name: `vis_deleted_${crypto.randomUUID().slice(0, 8)}`,
                description: 'deleted project',
                accessGroups: [
                    {
                        rights: AccessGroupRights.READ,
                        accessGroupUUID: await primaryGroupOf(guest),
                    },
                ],
            },
            owner,
        );
        await database.getRepository(ProjectEntity).softDelete(projectUuid);

        const { users } = await get<UserSearchResultsDto>(
            owner,
            `/users/search?search=${encodeURIComponent(guest.name)}`,
        );

        expect(users.map((user) => user.uuid)).not.toContain(guest.uuid);
    });

    test('if an editor removes themselves from a group they can no longer see, should answer with the group without members', async () => {
        const leaving = await createUser('leggedrobotics.com');
        const staying = await createUser('leggedrobotics.com');
        const groupUuid = await createAccessGroupUsingPost(
            { name: `vis_leave_${crypto.randomUUID().slice(0, 8)}` },
            leaving,
            [leaving, staying],
        );
        await database.getRepository(GroupMembershipEntity).update(
            {
                accessGroup: { uuid: groupUuid },
                user: { uuid: staying.uuid },
            },
            { canEditGroup: true },
        );

        const headers = new HeaderCreator(leaving);
        const response = await fetch(
            `${DEFAULT_URL}/access-groups/${groupUuid}/users/${leaving.uuid}`,
            { method: 'DELETE', headers: headers.getHeaders() },
        );
        const group = (await response.json()) as AccessGroupDto;

        expect(response.status).toBe(200);
        expect(group.uuid).toBe(groupUuid);
        expect(group.memberships).toEqual([]);
    });
});
