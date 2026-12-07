import {
    AccessGroupEntity,
    GroupMembershipEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import { AccessGroupEventType, AccessGroupRights } from '@kleinkram/shared';
import { createProjectUsingPost, getAuthHeaders } from '../../utils/api-calls';
import {
    database,
    getUserFromDatabase,
    mockDatabaseUser,
} from '../../utils/database-utilities';
import {
    setupDatabaseHooks,
    setupTestEnvironment,
} from '../../utils/test-helpers';
import { DEFAULT_URL } from '../utilities';

interface AuditRow {
    type: AccessGroupEventType;
    groupName: string;
    actorUuid: string | null;
    details: Record<string, unknown>;
}

const send = async (
    user: UserEntity,
    method: string,
    path: string,
    body?: unknown,
): Promise<{ status: number; json: unknown }> => {
    const response = await fetch(`${DEFAULT_URL}${path}`, {
        method,
        headers: {
            // eslint-disable-next-line @typescript-eslint/naming-convention
            'Content-Type': 'application/json',
            ...getAuthHeaders(user),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    return {
        status: response.status,
        json: text === '' ? undefined : (JSON.parse(text) as unknown),
    };
};

const createGroup = async (user: UserEntity, name: string): Promise<string> => {
    const created = await send(user, 'POST', '/access-groups', { name });
    expect(created.status).toBeLessThan(300);
    return (created.json as { uuid: string }).uuid;
};

const grant = async (
    user: UserEntity,
    groupUuid: string,
    projectUuid: string,
    rights: AccessGroupRights,
): Promise<void> => {
    const response = await send(
        user,
        'POST',
        `/access-groups/${groupUuid}/projects`,
        { projects: [{ projectUuid, rights }] },
    );
    expect(response.status).toBeLessThan(300);
};

/** Makes the given groups the only ones with access to the project. */
const handOver = async (
    user: UserEntity,
    projectUuid: string,
    groups: { uuid: string; name: string; rights: AccessGroupRights }[],
): Promise<void> => {
    const response = await send(
        user,
        'POST',
        `/projects/${projectUuid}/access`,
        groups.map((group) => ({
            ...group,
            type: 'CUSTOM',
            memberCount: 1,
        })),
    );
    expect(response.status).toBeLessThan(300);
};

const auditRows = (groupUuid: string): Promise<AuditRow[]> =>
    database.query(
        `SELECT "type", "groupName", "actorUuid", "details" FROM "access_group_event" WHERE "accessGroupUuid" = $1 ORDER BY "createdAt"`,
        [groupUuid],
    );

/** Waits for the events that are written after the request returns. */
const waitForAuditRows = async (
    groupUuid: string,
    count: number,
): Promise<AuditRow[]> => {
    for (let attempt = 0; attempt < 20; attempt++) {
        const rows = await auditRows(groupUuid);
        if (rows.length >= count) return rows;
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return auditRows(groupUuid);
};

const membershipCount = async (groupUuid: string): Promise<number> => {
    const [row] = (await database.query(
        `SELECT count(*)::int AS "count" FROM "group_membership" WHERE "accessGroupUuid" = $1`,
        [groupUuid],
    )) as { count: number }[];
    return row.count;
};

const softDeleteGroup = async (groupUuid: string): Promise<void> => {
    const repository = database.getRepository(AccessGroupEntity);
    await repository.softRemove(
        await repository.findOneOrFail({ where: { uuid: groupUuid } }),
    );
};

describe('Access Group Deletion', () => {
    setupDatabaseHooks();

    test('should keep the audit log of a deleted group and record the deletion', async () => {
        const { user, projectUuid } = await setupTestEnvironment();
        const groupUuid = await createGroup(user, 'short-lived-group');
        await grant(user, groupUuid, projectUuid, AccessGroupRights.WRITE);
        await waitForAuditRows(groupUuid, 2);

        const response = await send(
            user,
            'DELETE',
            `/access-groups/${groupUuid}`,
        );

        expect(response.status).toBeLessThan(300);
        const rows = await auditRows(groupUuid);
        expect(rows.map((row) => row.type)).toEqual([
            AccessGroupEventType.CREATE_GROUP,
            AccessGroupEventType.ADD_PROJECT,
            AccessGroupEventType.DELETE_GROUP,
        ]);
        expect(rows.every((row) => row.groupName === 'short-lived-group')).toBe(
            true,
        );
        const deletion = rows[2];
        expect(deletion.actorUuid).toBe(user.uuid);
        expect(deletion.details).toEqual({
            projects: [{ projectUuid, rights: AccessGroupRights.WRITE }],
            missions: [],
            memberCount: 1,
        });
    });

    test('should not record a deletion that is refused', async () => {
        const { user, projectUuid } = await setupTestEnvironment();
        const groupUuid = await createGroup(user, 'only-owners');
        await handOver(user, projectUuid, [
            {
                uuid: groupUuid,
                name: 'only-owners',
                rights: AccessGroupRights.DELETE,
            },
        ]);

        const response = await send(
            user,
            'DELETE',
            `/access-groups/${groupUuid}`,
        );

        expect(response.status).toBe(409);
        const rows = await auditRows(groupUuid);
        expect(
            rows.some((row) => row.type === AccessGroupEventType.DELETE_GROUP),
        ).toBe(false);
    });

    test('should refuse to delete a group in the database while it has project access', async () => {
        const { user, projectUuid } = await setupTestEnvironment();
        const groupUuid = await createGroup(user, 'granted-group');
        await grant(user, groupUuid, projectUuid, AccessGroupRights.READ);

        expect(await membershipCount(groupUuid)).toBe(1);

        await expect(
            database.query(`DELETE FROM "access_group" WHERE "uuid" = $1`, [
                groupUuid,
            ]),
        ).rejects.toMatchObject({ code: '23503' });

        await database.query(
            `DELETE FROM "project_access" WHERE "accessGroupUuid" = $1`,
            [groupUuid],
        );
        await database.query(`DELETE FROM "access_group" WHERE "uuid" = $1`, [
            groupUuid,
        ]);
        expect(await membershipCount(groupUuid)).toBe(0);
        const rows = await auditRows(groupUuid);
        expect(rows.length).toBeGreaterThan(0);
    });

    test('should list the access of a project without the grants of a soft-deleted group', async () => {
        const { user, projectUuid } = await setupTestEnvironment();
        const groupUuid = await createGroup(user, 'stale-affiliation');
        await grant(user, groupUuid, projectUuid, AccessGroupRights.READ);
        await softDeleteGroup(groupUuid);

        const access = await send(
            user,
            'GET',
            `/projects/${projectUuid}/access`,
        );
        const project = await send(user, 'GET', `/projects/${projectUuid}`);

        expect(access.status).toBe(200);
        const entries = (access.json as { data: { uuid: string }[] }).data;
        expect(entries.some((entry) => entry.uuid === groupUuid)).toBe(false);
        expect(entries.length).toBeGreaterThan(0);
        expect(project.status).toBe(200);
    });

    test('if a soft-deleted group gives its members no access', async () => {
        const { user, projectUuid } = await setupTestEnvironment();
        const memberUuid = await mockDatabaseUser(
            'member@third-party.com',
            'Member',
        );
        const member = await getUserFromDatabase(memberUuid);
        const groupUuid = await createGroup(user, 'readers');
        await database.getRepository(GroupMembershipEntity).save({
            accessGroup: { uuid: groupUuid },
            user: { uuid: memberUuid },
            canEditGroup: false,
        });
        await grant(user, groupUuid, projectUuid, AccessGroupRights.READ);
        const before = await send(member, 'GET', `/projects/${projectUuid}`);
        expect(before.status).toBe(200);

        await softDeleteGroup(groupUuid);

        const after = await send(member, 'GET', `/projects/${projectUuid}`);
        expect(after.status).toBe(403);
    });

    test('should not count the delete rights of a soft-deleted group as an owner', async () => {
        const { user, projectUuid } = await setupTestEnvironment();
        const staleUuid = await createGroup(user, 'stale-owners');
        const ownerUuid = await createGroup(user, 'active-owners');
        await handOver(user, projectUuid, [
            {
                uuid: staleUuid,
                name: 'stale-owners',
                rights: AccessGroupRights.DELETE,
            },
            {
                uuid: ownerUuid,
                name: 'active-owners',
                rights: AccessGroupRights.DELETE,
            },
        ]);
        await softDeleteGroup(staleUuid);

        const response = await send(
            user,
            'DELETE',
            `/access-groups/${ownerUuid}`,
        );

        expect(response.status).toBe(409);
        expect((response.json as { message: string }).message).toContain(
            'is the only group with delete rights',
        );
    });

    test('should record the access to a deleted project in the deletion event', async () => {
        const { user } = await setupTestEnvironment();
        const projectUuid = await createProjectUsingPost(
            { name: 'deleted_project', description: 'deleted first' },
            user,
        );
        const groupUuid = await createGroup(user, 'outlives-project');
        await grant(user, groupUuid, projectUuid, AccessGroupRights.READ);
        const projectDeletion = await send(
            user,
            'DELETE',
            `/projects/${projectUuid}`,
        );
        expect(projectDeletion.status).toBeLessThan(300);

        const response = await send(
            user,
            'DELETE',
            `/access-groups/${groupUuid}`,
        );

        expect(response.status).toBeLessThan(300);
        const rows = await auditRows(groupUuid);
        const deletion = rows.find(
            (row) => row.type === AccessGroupEventType.DELETE_GROUP,
        );
        expect(deletion?.details.projects).toEqual([
            { projectUuid, rights: AccessGroupRights.READ },
        ]);
    });

    test('should keep the grants of a soft-deleted group when the project access is saved', async () => {
        const { user, projectUuid } = await setupTestEnvironment();
        const groupUuid = await createGroup(user, 'returning-affiliation');
        await grant(user, groupUuid, projectUuid, AccessGroupRights.WRITE);
        await softDeleteGroup(groupUuid);
        const listed = await send(
            user,
            'GET',
            `/projects/${projectUuid}/access`,
        );
        const visible = (listed.json as { data: unknown[] }).data;

        const save = await send(
            user,
            'POST',
            `/projects/${projectUuid}/access`,
            visible,
        );
        expect(save.status).toBeLessThan(300);
        await database
            .getRepository(AccessGroupEntity)
            .restore({ uuid: groupUuid });

        const access = await send(
            user,
            'GET',
            `/projects/${projectUuid}/access`,
        );
        const entries = (
            access.json as { data: { uuid: string; rights: number }[] }
        ).data;
        expect(entries.find((entry) => entry.uuid === groupUuid)?.rights).toBe(
            AccessGroupRights.WRITE,
        );
    });
});
