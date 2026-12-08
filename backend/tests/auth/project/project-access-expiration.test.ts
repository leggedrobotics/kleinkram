import {
    AccessGroupEntity,
    ProjectAccessEntity,
    ProjectEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import {
    AccessGroupRights,
    AccessGroupType,
    PUBLIC_ACCESS_GROUP,
} from '@kleinkram/shared';
import { createProjectUsingPost, HeaderCreator } from '../../utils/api-calls';
import { database } from '../../utils/database-utilities';
import { setupDatabaseHooks } from '../../utils/test-helpers';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../utilities';

/**
 * A project access entry can have an end date (`expirationDate`, shown as
 * "Access until"). After it, the entry gives no rights. It is separate from
 * the end of a group membership.
 */

interface ProjectAccessEntry {
    uuid: string;
    name: string;
    type: AccessGroupType;
    memberCount: number;
    rights: AccessGroupRights;
    expirationDate?: string | null;
}

const DAY = 24 * 60 * 60 * 1000;
const inDays = (days: number): string =>
    new Date(Date.now() + days * DAY).toISOString();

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
        body: body === undefined ? undefined : JSON.stringify(body),
    });
};

const personalGroup = (user: UserEntity): Promise<AccessGroupEntity> =>
    database.getRepository(AccessGroupEntity).findOneOrFail({
        where: { name: user.name, type: AccessGroupType.PRIMARY },
    });

const storedAccess = (
    projectUuid: string,
    groupUuid: string,
): Promise<ProjectAccessEntity | null> =>
    database.getRepository(ProjectAccessEntity).findOne({
        where: {
            project: { uuid: projectUuid },
            accessGroup: { uuid: groupUuid },
        },
    });

/** The stored end date of an entry; undefined without an entry */
const storedEnd = async (
    projectUuid: string,
    groupUuid: string,
): Promise<Date | null | undefined> => {
    const access = await storedAccess(projectUuid, groupUuid);
    return access?.expirationDate;
};

const getProjectAccess = async (
    user: UserEntity,
    projectUuid: string,
): Promise<ProjectAccessEntry[]> => {
    const response = await request(
        user,
        'GET',
        `/projects/${projectUuid}/access`,
    );
    expect(response.status).toBe(200);
    const json = (await response.json()) as { data: ProjectAccessEntry[] };
    return json.data;
};

/** Replaces the entry of `groupUuid` with `change`, keeps the others */
const withEntry = (
    entries: ProjectAccessEntry[],
    groupUuid: string,
    change: Partial<ProjectAccessEntry>,
): ProjectAccessEntry[] =>
    entries.map((entry) =>
        entry.uuid === groupUuid ? { ...entry, ...change } : entry,
    );

/** Moves the end date of an entry into the past, as if time had passed */
const endAccess = async (
    projectUuid: string,
    groupUuid: string,
): Promise<void> => {
    const access = await storedAccess(projectUuid, groupUuid);
    if (!access) throw new Error('No access entry');
    access.expirationDate = new Date(Date.now() - DAY);
    await database.getRepository(ProjectAccessEntity).save(access);
};

/**
 * A project owned by `owner` (DELETE), with `guest` (READ) and `writer`
 * (WRITE) on their personal groups. Guest and writer are external users, so
 * they get no rights from the default access config.
 */
const setupProject = async (): Promise<{
    owner: UserEntity;
    guest: UserEntity;
    writer: UserEntity;
    projectUuid: string;
    ownerGroup: AccessGroupEntity;
    guestGroup: AccessGroupEntity;
}> => {
    const { user: owner } = await generateAndFetchDatabaseUser(
        'internal',
        'user',
    );
    const { user: guest } = await generateAndFetchDatabaseUser(
        'external',
        'user',
    );
    const { user: writer } = await generateAndFetchDatabaseUser(
        'external',
        'user',
    );
    const guestGroup = await personalGroup(guest);
    const writerGroup = await personalGroup(writer);

    const projectUuid = await createProjectUsingPost(
        {
            name: 'access_until_project',
            description: 'Project for access end date tests',
            accessGroups: [
                {
                    rights: AccessGroupRights.READ,
                    accessGroupUUID: guestGroup.uuid,
                },
                {
                    rights: AccessGroupRights.WRITE,
                    accessGroupUUID: writerGroup.uuid,
                },
            ],
        },
        owner,
    );
    const ownerGroup = await personalGroup(owner);

    return { owner, guest, writer, projectUuid, ownerGroup, guestGroup };
};

describe('Project Access End Date', () => {
    setupDatabaseHooks();

    test('should store and return the end date of an entry', async () => {
        const { owner, projectUuid, guestGroup } = await setupProject();
        const end = inDays(30);

        const entries = await getProjectAccess(owner, projectUuid);
        const response = await request(
            owner,
            'POST',
            `/projects/${projectUuid}/access`,
            withEntry(entries, guestGroup.uuid, { expirationDate: end }),
        );

        expect(response.status).toBe(201);
        const stored = await getProjectAccess(owner, projectUuid);
        const guestEntry = stored.find(
            (entry) => entry.uuid === guestGroup.uuid,
        );
        expect(guestEntry?.expirationDate).toBe(end);
    });

    test('should keep access until the end date and remove it after', async () => {
        const { owner, guest, projectUuid, guestGroup } = await setupProject();

        const entries = await getProjectAccess(owner, projectUuid);
        await request(
            owner,
            'POST',
            `/projects/${projectUuid}/access`,
            withEntry(entries, guestGroup.uuid, { expirationDate: inDays(1) }),
        );
        const before = await request(guest, 'GET', `/projects/${projectUuid}`);
        expect(before.status).toBe(200);

        await endAccess(projectUuid, guestGroup.uuid);

        const after = await request(guest, 'GET', `/projects/${projectUuid}`);
        expect(after.status).toBe(403);
    });

    test('should reject an end date in the past', async () => {
        const { owner, projectUuid, guestGroup } = await setupProject();

        const entries = await getProjectAccess(owner, projectUuid);
        const response = await request(
            owner,
            'POST',
            `/projects/${projectUuid}/access`,
            withEntry(entries, guestGroup.uuid, {
                expirationDate: inDays(-1),
            }),
        );

        expect(response.status).toBe(400);
        expect(await storedEnd(projectUuid, guestGroup.uuid)).toBeNull();
    });

    test('should reject an end date on public access', async () => {
        const { owner, projectUuid } = await setupProject();

        const entries = await getProjectAccess(owner, projectUuid);
        const response = await request(
            owner,
            'POST',
            `/projects/${projectUuid}/access`,
            [
                ...entries,
                {
                    uuid: PUBLIC_ACCESS_GROUP.uuid,
                    name: PUBLIC_ACCESS_GROUP.name,
                    type: AccessGroupType.PUBLIC,
                    memberCount: 0,
                    rights: AccessGroupRights.READ,
                    expirationDate: inDays(30),
                },
            ],
        );

        expect(response.status).toBe(400);
        expect(
            await storedAccess(projectUuid, PUBLIC_ACCESS_GROUP.uuid),
        ).toBeNull();
    });

    test('should reject an end date on the last delete entry without one', async () => {
        const { owner, projectUuid, ownerGroup } = await setupProject();

        const entries = await getProjectAccess(owner, projectUuid);
        const response = await request(
            owner,
            'POST',
            `/projects/${projectUuid}/access`,
            withEntry(entries, ownerGroup.uuid, { expirationDate: inDays(30) }),
        );

        expect(response.status).toBe(409);
        expect(await storedEnd(projectUuid, ownerGroup.uuid)).toBeNull();
    });

    test('should reject a writer setting an end date on a delete entry', async () => {
        const { owner, writer, projectUuid, guestGroup } = await setupProject();

        // a second delete entry, so the one-owner rule doesn't decide this
        const entries = withEntry(
            await getProjectAccess(owner, projectUuid),
            guestGroup.uuid,
            { rights: AccessGroupRights.DELETE },
        );
        const promote = await request(
            owner,
            'POST',
            `/projects/${projectUuid}/access`,
            entries,
        );
        expect(promote.status).toBe(201);

        const response = await request(
            writer,
            'POST',
            `/projects/${projectUuid}/access`,
            withEntry(entries, guestGroup.uuid, { expirationDate: inDays(1) }),
        );

        expect(response.status).toBe(409);
        expect(await storedEnd(projectUuid, guestGroup.uuid)).toBeNull();
    });

    test('should keep an ended entry when the list is saved unchanged', async () => {
        const { owner, projectUuid, guestGroup } = await setupProject();

        const entries = await getProjectAccess(owner, projectUuid);
        await request(
            owner,
            'POST',
            `/projects/${projectUuid}/access`,
            withEntry(entries, guestGroup.uuid, { expirationDate: inDays(1) }),
        );
        await endAccess(projectUuid, guestGroup.uuid);

        const response = await request(
            owner,
            'POST',
            `/projects/${projectUuid}/access`,
            await getProjectAccess(owner, projectUuid),
        );

        expect(response.status).toBe(201);
        const end = await storedEnd(projectUuid, guestGroup.uuid);
        expect(end?.getTime()).toBeLessThan(Date.now());
    });

    test('should give access again when a user whose access ended is added again', async () => {
        const { owner, guest, projectUuid, guestGroup } = await setupProject();

        const entries = await getProjectAccess(owner, projectUuid);
        await request(
            owner,
            'POST',
            `/projects/${projectUuid}/access`,
            withEntry(entries, guestGroup.uuid, { expirationDate: inDays(1) }),
        );
        await endAccess(projectUuid, guestGroup.uuid);

        const response = await request(
            owner,
            'POST',
            `/projects/${projectUuid}/users`,
            { userUuid: guest.uuid, rights: AccessGroupRights.READ },
        );

        expect(response.status).toBe(201);
        expect(await storedEnd(projectUuid, guestGroup.uuid)).toBeNull();
        const project = await request(guest, 'GET', `/projects/${projectUuid}`);
        expect(project.status).toBe(200);
    });

    test('should let a writer add a user again whose delete access ended', async () => {
        const { owner, writer, guest, projectUuid, guestGroup } =
            await setupProject();

        const entries = await getProjectAccess(owner, projectUuid);
        const promote = await request(
            owner,
            'POST',
            `/projects/${projectUuid}/access`,
            withEntry(entries, guestGroup.uuid, {
                rights: AccessGroupRights.DELETE,
                expirationDate: inDays(1),
            }),
        );
        expect(promote.status).toBe(201);
        await endAccess(projectUuid, guestGroup.uuid);

        // the ended delete entry gives no rights, so the writer only needs
        // the rights it adds
        const response = await request(
            writer,
            'POST',
            `/projects/${projectUuid}/users`,
            { userUuid: guest.uuid, rights: AccessGroupRights.READ },
        );

        expect(response.status).toBe(201);
        const access = await storedAccess(projectUuid, guestGroup.uuid);
        expect(access?.rights).toBe(AccessGroupRights.READ);
        expect(access?.expirationDate).toBeNull();
    });

    test('should not delete a group if the other delete entries end', async () => {
        const { owner, projectUuid, ownerGroup } = await setupProject();
        const created = await request(owner, 'POST', '/access-groups', {
            name: 'lasting-owners',
        });
        const group = (await created.json()) as { uuid: string };
        const groupUuid = group.uuid;

        // the new group becomes the only owner without an end date
        const entries = await getProjectAccess(owner, projectUuid);
        const handover = await request(
            owner,
            'POST',
            `/projects/${projectUuid}/access`,
            [
                ...withEntry(entries, ownerGroup.uuid, {
                    expirationDate: inDays(30),
                }),
                {
                    uuid: groupUuid,
                    name: 'lasting-owners',
                    type: AccessGroupType.CUSTOM,
                    memberCount: 1,
                    rights: AccessGroupRights.DELETE,
                },
            ],
        );
        expect(handover.status).toBe(201);

        const response = await request(
            owner,
            'DELETE',
            `/access-groups/${groupUuid}`,
        );

        expect(response.status).toBe(409);
        expect(await storedAccess(projectUuid, groupUuid)).not.toBeNull();
    });

    test('should return the end date in the project list of a group', async () => {
        const { owner, projectUuid } = await setupProject();
        const created = await request(owner, 'POST', '/access-groups', {
            name: 'dated-readers',
        });
        const group = (await created.json()) as { uuid: string };
        const end = inDays(30);

        const entries = await getProjectAccess(owner, projectUuid);
        const grant = await request(
            owner,
            'POST',
            `/projects/${projectUuid}/access`,
            [
                ...entries,
                {
                    uuid: group.uuid,
                    name: 'dated-readers',
                    type: AccessGroupType.CUSTOM,
                    memberCount: 1,
                    rights: AccessGroupRights.READ,
                    expirationDate: end,
                },
            ],
        );
        expect(grant.status).toBe(201);

        const response = await request(
            owner,
            'GET',
            `/access-groups/${group.uuid}`,
        );
        expect(response.status).toBe(200);
        const json = (await response.json()) as {
            projectAccesses: { uuid: string; expirationDate: string | null }[];
        };
        const access = json.projectAccesses.find(
            (entry) => entry.uuid === projectUuid,
        );
        expect(access?.expirationDate).toBe(end);
    });

    test('should store the end date given when a project is created', async () => {
        const { user: owner } = await generateAndFetchDatabaseUser(
            'internal',
            'user',
        );
        const { user: guest } = await generateAndFetchDatabaseUser(
            'external',
            'user',
        );
        const guestGroup = await personalGroup(guest);
        const end = inDays(30);

        const projectUuid = await createProjectUsingPost(
            {
                name: 'access_until_on_create',
                description: 'Project created with an access end date',
                accessGroups: [
                    {
                        rights: AccessGroupRights.READ,
                        accessGroupUUID: guestGroup.uuid,
                        expirationDate: end,
                    },
                ],
            },
            owner,
        );

        const stored = await getProjectAccess(owner, projectUuid);
        const guestEntry = stored.find(
            (entry) => entry.uuid === guestGroup.uuid,
        );
        expect(guestEntry?.expirationDate).toBe(end);
    });

    test('if an end date given when a project is created is in the past, should reject the project', async () => {
        const { user: owner } = await generateAndFetchDatabaseUser(
            'internal',
            'user',
        );
        const { user: guest } = await generateAndFetchDatabaseUser(
            'external',
            'user',
        );
        const guestGroup = await personalGroup(guest);

        const response = await request(owner, 'POST', '/projects', {
            name: 'access_ended_on_create',
            description: 'Project created with an ended access',
            accessGroups: [
                {
                    rights: AccessGroupRights.READ,
                    accessGroupUUID: guestGroup.uuid,
                    expirationDate: inDays(-1),
                },
            ],
        });

        expect(response.status).toBe(400);
    });

    test('if a project would be created without a delete entry that does not end, should reject it', async () => {
        const { user: owner } = await generateAndFetchDatabaseUser(
            'internal',
            'user',
        );
        const ownerGroup = await personalGroup(owner);

        const response = await request(owner, 'POST', '/projects', {
            name: 'owner_ends_on_create',
            description: 'Project whose only owner entry ends',
            accessGroups: [
                {
                    rights: AccessGroupRights.DELETE,
                    accessGroupUUID: ownerGroup.uuid,
                    expirationDate: inDays(30),
                },
            ],
        });

        expect(response.status).toBe(409);
        const created = await database
            .getRepository(ProjectEntity)
            .exists({ where: { name: 'owner_ends_on_create' } });
        expect(created).toBe(false);
    });

    test('if the creator is listed by user UUID with an end date, should end their primary group', async () => {
        const { user: owner } = await generateAndFetchDatabaseUser(
            'internal',
            'user',
        );

        const response = await request(owner, 'POST', '/projects', {
            name: 'creator_ends_on_create',
            description: 'Project whose creator is listed with an end date',
            accessGroups: [
                {
                    rights: AccessGroupRights.DELETE,
                    userUuid: owner.uuid,
                    expirationDate: inDays(30),
                },
            ],
        });

        expect(response.status).toBe(409);
        const created = await database
            .getRepository(ProjectEntity)
            .exists({ where: { name: 'creator_ends_on_create' } });
        expect(created).toBe(false);
    });
});
