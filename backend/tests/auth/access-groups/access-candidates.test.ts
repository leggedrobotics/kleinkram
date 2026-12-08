import type { AccessCandidatesDto } from '@kleinkram/api-dto';
import {
    AccessGroupEntity,
    GroupMembershipEntity,
    ProjectEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import {
    AccessGroupRights,
    AccessGroupType,
    PUBLIC_ACCESS_GROUP,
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

/** A user whose name the searches below can find on its own */
const createUser = async (
    domain: 'leggedrobotics.com' | 'third-party.com',
): Promise<UserEntity> => {
    const id = crypto.randomUUID().slice(0, 8);
    const email = `cand${id}@${domain}`;
    const uuid = await mockDatabaseUser(email, `Candidate ${id}`);
    const user = await getUserFromDatabase(uuid);
    // the email column is not selected by default
    user.email = email;
    return user;
};

/** An external user: no affiliation group, so the search is scoped */
const createExternal = (): Promise<UserEntity> => createUser('third-party.com');

/** An internal user: member of the dev config's affiliation group */
const createInternal = (): Promise<UserEntity> =>
    createUser('leggedrobotics.com');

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

const searchCandidates = async (
    requester: UserEntity,
    term: string,
): Promise<{ status: number; body: AccessCandidatesDto; raw: string }> => {
    const headers = new HeaderCreator(requester);
    const response = await fetch(
        `${DEFAULT_URL}/access-groups/candidates?search=${encodeURIComponent(term)}`,
        { headers: headers.getHeaders() },
    );
    const raw = await response.text();
    return {
        status: response.status,
        body: JSON.parse(raw) as AccessCandidatesDto,
        raw,
    };
};

const foundUuids = (body: AccessCandidatesDto): string[] =>
    body.data.map((candidate) => candidate.uuid);

describe('Access Candidate Search', () => {
    setupDatabaseHooks();

    test('should let an external user search without create rights', async () => {
        const external = await createExternal();

        const { status } = await searchCandidates(external, '');

        expect(status).toBe(200);
    });

    test('if an external user shares nothing with a user, should not find them by name', async () => {
        const external = await createExternal();
        const stranger = await createInternal();

        const { body } = await searchCandidates(external, stranger.name);

        expect(foundUuids(body)).not.toContain(await primaryGroupOf(stranger));
    });

    test('should find a user by exact email for an external user, with the full address', async () => {
        const external = await createExternal();
        const stranger = await createInternal();

        const { body } = await searchCandidates(
            external,
            stranger.email?.toUpperCase() ?? '',
        );

        expect(body.data[0]?.uuid).toBe(await primaryGroupOf(stranger));
        expect(body.data[0]?.type).toBe(AccessGroupType.PRIMARY);
        expect(body.data[0]?.emailHint).toBe(stranger.email);
    });

    test('should find a user sharing a custom group with an external user by name', async () => {
        const creator = await createInternal();
        const external = await createExternal();
        const colleague = await createExternal();
        await createAccessGroupUsingPost(
            { name: `cand_team_${crypto.randomUUID().slice(0, 8)}` },
            creator,
            [creator, external, colleague],
        );

        const { body } = await searchCandidates(external, colleague.name);

        const found = body.data.find(
            (candidate) => candidate.name === colleague.name,
        );
        expect(found?.uuid).toBe(await primaryGroupOf(colleague));
        // no shared affiliation group, so the address stays masked
        expect(found?.emailHint).toMatch(/^c•••••@third-party\.com$/);
    });

    test('should find a user sharing a project with an external user by name', async () => {
        const creator = await createInternal();
        const external = await createExternal();
        const coworker = await createExternal();
        await createProjectUsingPost(
            {
                name: `cand_project_${crypto.randomUUID().slice(0, 8)}`,
                description: 'shared project',
                accessGroups: [
                    {
                        rights: AccessGroupRights.WRITE,
                        accessGroupUUID: await primaryGroupOf(external),
                    },
                    {
                        rights: AccessGroupRights.READ,
                        accessGroupUUID: await primaryGroupOf(coworker),
                    },
                ],
            },
            creator,
        );

        const coworkerResult = await searchCandidates(external, coworker.name);
        const creatorResult = await searchCandidates(external, creator.name);

        expect(foundUuids(coworkerResult.body)).toContain(
            await primaryGroupOf(coworker),
        );
        expect(foundUuids(creatorResult.body)).toContain(
            await primaryGroupOf(creator),
        );
    });

    test('if the only shared project is deleted, should not find the collaborator by name', async () => {
        const creator = await createInternal();
        const external = await createExternal();
        const coworker = await createExternal();
        const projectUuid = await createProjectUsingPost(
            {
                name: `cand_deleted_${crypto.randomUUID().slice(0, 8)}`,
                description: 'deleted project',
                accessGroups: [
                    {
                        rights: AccessGroupRights.WRITE,
                        accessGroupUUID: await primaryGroupOf(external),
                    },
                    {
                        rights: AccessGroupRights.READ,
                        accessGroupUUID: await primaryGroupOf(coworker),
                    },
                ],
            },
            creator,
        );
        await database.getRepository(ProjectEntity).softDelete(projectUuid);

        const { body } = await searchCandidates(external, coworker.name);

        expect(foundUuids(body)).not.toContain(await primaryGroupOf(coworker));
    });

    test('if two users only share a public project, should not find each other by name', async () => {
        const creator = await createInternal();
        const external = await createExternal();
        const other = await createExternal();
        await createProjectUsingPost(
            {
                name: `cand_public_${crypto.randomUUID().slice(0, 8)}`,
                description: 'public project',
                accessGroups: [
                    {
                        rights: AccessGroupRights.READ,
                        accessGroupUUID: PUBLIC_ACCESS_GROUP.uuid,
                    },
                    {
                        rights: AccessGroupRights.READ,
                        accessGroupUUID: await primaryGroupOf(other),
                    },
                ],
            },
            creator,
        );

        const { body } = await searchCandidates(external, other.name);

        expect(foundUuids(body)).not.toContain(await primaryGroupOf(other));
    });

    test('if a shared membership has expired, should not find the user by name', async () => {
        const creator = await createInternal();
        const external = await createExternal();
        const former = await createExternal();
        const groupUuid = await createAccessGroupUsingPost(
            { name: `cand_expired_${crypto.randomUUID().slice(0, 8)}` },
            creator,
            [creator, external, former],
        );
        await database.getRepository(GroupMembershipEntity).update(
            {
                accessGroup: { uuid: groupUuid },
                user: { uuid: external.uuid },
            },
            { expirationDate: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000) },
        );

        const { body } = await searchCandidates(external, former.name);

        expect(foundUuids(body)).not.toContain(await primaryGroupOf(former));
    });

    test('should list only the custom groups an external user is a member of', async () => {
        const creator = await createInternal();
        const external = await createExternal();
        const tag = crypto.randomUUID().slice(0, 8);
        const own = await createAccessGroupUsingPost(
            { name: `cand_own_${tag}` },
            creator,
            [creator, external],
        );
        const foreign = await createAccessGroupUsingPost(
            { name: `cand_foreign_${tag}` },
            creator,
            [creator],
        );

        const { body } = await searchCandidates(external, tag);

        expect(foundUuids(body)).toContain(own);
        expect(foundUuids(body)).not.toContain(foreign);
        const ownCandidate = body.data.find((c) => c.uuid === own);
        expect(ownCandidate?.memberCount).toBe(2);
        expect(ownCandidate?.emailHint).toBeNull();
    });

    test('should let a member of an affiliation group find colleagues by name, with their full email', async () => {
        const internal = await createInternal();
        const colleague = await createInternal();

        const { body } = await searchCandidates(internal, colleague.name);

        const found = body.data.find(
            (candidate) => candidate.name === colleague.name,
        );
        expect(found?.uuid).toBe(await primaryGroupOf(colleague));
        expect(found?.emailHint).toBe(colleague.email);
    });

    test('if a member of an affiliation group shares nothing with a user or group, should not find them by name', async () => {
        const internal = await createInternal();
        const creator = await createInternal();
        const stranger = await createExternal();
        const tag = crypto.randomUUID().slice(0, 8);
        const foreign = await createAccessGroupUsingPost(
            { name: `cand_foreign_${tag}` },
            creator,
            [creator],
        );

        const groups = await searchCandidates(internal, tag);
        const users = await searchCandidates(internal, stranger.name);

        expect(foundUuids(groups.body)).not.toContain(foreign);
        expect(foundUuids(users.body)).not.toContain(
            await primaryGroupOf(stranger),
        );
    });

    test('if a project grants access to a group, should not find its members by name through that project', async () => {
        const owner = await createInternal();
        const groupCreator = await createInternal();
        const outsider = await createExternal();
        const groupUuid = await createAccessGroupUsingPost(
            { name: `cand_granted_${crypto.randomUUID().slice(0, 8)}` },
            groupCreator,
            [groupCreator, outsider],
        );
        await createProjectUsingPost(
            {
                name: `cand_group_grant_${crypto.randomUUID().slice(0, 8)}`,
                description: 'group grant',
                accessGroups: [
                    {
                        rights: AccessGroupRights.READ,
                        accessGroupUUID: groupUuid,
                    },
                ],
            },
            owner,
        );

        const { body } = await searchCandidates(owner, outsider.name);

        expect(foundUuids(body)).not.toContain(await primaryGroupOf(outsider));
    });

    test('should let an admin find every group and user by name', async () => {
        const admin = await createInternal();
        admin.role = UserRole.ADMIN;
        await database
            .getRepository(UserEntity)
            .update({ uuid: admin.uuid }, { role: UserRole.ADMIN });
        const creator = await createInternal();
        const stranger = await createExternal();
        const tag = crypto.randomUUID().slice(0, 8);
        const foreign = await createAccessGroupUsingPost(
            { name: `cand_foreign_${tag}` },
            creator,
            [creator],
        );

        const groups = await searchCandidates(admin, tag);
        const users = await searchCandidates(admin, stranger.name);

        expect(foundUuids(groups.body)).toContain(foreign);
        expect(foundUuids(users.body)).toContain(
            await primaryGroupOf(stranger),
        );
    });

    test('should never return member lists or the public group', async () => {
        const creator = await createInternal();
        const member = await createInternal();
        const external = await createExternal();
        const tag = crypto.randomUUID().slice(0, 8);
        await createAccessGroupUsingPost(
            { name: `cand_list_${tag}` },
            creator,
            [creator, member, external],
        );

        // a member who cannot edit the group
        const { body, raw } = await searchCandidates(member, '');

        expect(raw).not.toContain('memberships');
        expect(raw).not.toContain(external.email);
        expect(foundUuids(body)).not.toContain(PUBLIC_ACCESS_GROUP.uuid);
    });
});
