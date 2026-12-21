import { appVersion } from '@/app-version';
import type {
    CreatedPersonalApiKeyDto,
    UserDisabledDto,
    UserOffboardingDto,
} from '@kleinkram/api-dto';
import {
    ActionTemplateEntity,
    GroupMembershipEntity,
    ProjectAccessEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import { ActionTriggerEntity } from '@kleinkram/backend-common/entities/action/action-trigger.entity';
import { SystemEventEntity } from '@kleinkram/backend-common/entities/system/system-event.entity';
import {
    AccessGroupRights,
    AccessGroupType,
    OwnershipTransferKind,
    SystemEventType,
    TriggerType,
    USER_DISABLED_ERROR_CODE,
    UserRole,
} from '@kleinkram/shared';
import { randomUUID } from 'node:crypto';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../auth/utilities';
import {
    createAccessGroupUsingPost,
    createActionUsingPost,
    createMissionUsingPost,
    createProjectUsingPost,
    getAuthHeaders,
} from '../utils/api-calls';
import { database, startTestSession } from '../utils/database-utilities';
import { setupDatabaseHooks } from '../utils/test-helpers';

const DAY_MS = 24 * 60 * 60 * 1000;

const request = async (
    method: string,
    path: string,
    headers: Record<string, string>,
    body?: unknown,
): Promise<Response> =>
    fetch(`${DEFAULT_URL}${path}`, {
        method,
        headers: {
            ...headers,
            ...(body === undefined
                ? {}
                : // eslint-disable-next-line @typescript-eslint/naming-convention
                  { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
    });

const keyHeaders = (key: string): Record<string, string> => ({
    // eslint-disable-next-line @typescript-eslint/naming-convention
    'kleinkram-client-version': appVersion,
    // eslint-disable-next-line @typescript-eslint/naming-convention
    'x-api-key': key,
});

/** The email column is not selected by default. */
const emailOf = async (user: UserEntity): Promise<string> => {
    const stored = await database.getRepository(UserEntity).findOneOrFail({
        where: { uuid: user.uuid },
        select: { uuid: true, email: true },
    });
    return stored.email ?? '';
};

const primaryGroupOf = async (user: UserEntity): Promise<string> => {
    const membership = await database
        .getRepository(GroupMembershipEntity)
        .findOneOrFail({
            where: {
                user: { uuid: user.uuid },
                accessGroup: { type: AccessGroupType.PRIMARY },
            },
            relations: { accessGroup: true },
        });
    return membership.accessGroup?.uuid ?? '';
};

const grantProject = async (
    user: UserEntity,
    projectUuid: string,
    rights: AccessGroupRights,
): Promise<void> => {
    await database.getRepository(ProjectAccessEntity).insert({
        rights,
        accessGroup: { uuid: await primaryGroupOf(user) },
        project: { uuid: projectUuid },
    });
};

describe('User offboarding', () => {
    setupDatabaseHooks();

    let admin: UserEntity;
    let leaver: UserEntity;
    let colleague: UserEntity;

    beforeEach(async () => {
        ({ user: admin } = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        ));
        ({ user: leaver } = await generateAndFetchDatabaseUser(
            'internal',
            'user',
        ));
        ({ user: colleague } = await generateAndFetchDatabaseUser(
            'internal',
            'user',
        ));
    }, 60_000);

    const disable = async (
        user: UserEntity,
        body: Record<string, unknown> = {},
        actor: UserEntity = admin,
    ): Promise<Response> =>
        request('POST', `/users/${user.uuid}/disable`, getAuthHeaders(actor), {
            email: await emailOf(user),
            ...body,
        });

    const meStatus = async (
        user: UserEntity,
    ): Promise<{ status: number; code?: string }> => {
        const response = await request(
            'GET',
            '/users/me',
            getAuthHeaders(user),
        );
        const body = (await response.json()) as { code?: string };
        return { status: response.status, code: body.code };
    };

    test('if the typed email does not match, should refuse to disable the user', async () => {
        const response = await disable(leaver, { email: 'someone@else.ch' });
        expect(response.status).toBe(400);
        expect(await meStatus(leaver)).toMatchObject({ status: 200 });
    });

    test('if an admin disables a user, should end their session with code user_disabled', async () => {
        const response = await disable(leaver, { reason: 'Left the lab' });
        expect(response.status).toBe(200);
        const result = (await response.json()) as UserDisabledDto;
        expect(result.sessionCount).toBe(1);

        expect(await meStatus(leaver)).toEqual({
            status: 401,
            code: USER_DISABLED_ERROR_CODE,
        });

        const stored = await database.getRepository(UserEntity).findOneOrFail({
            where: { uuid: leaver.uuid },
            select: { uuid: true, disabledAt: true, disabledReason: true },
        });
        expect(stored.disabledAt).not.toBeNull();
        expect(stored.disabledReason).toBe('Left the lab');

        const event = await database
            .getRepository(SystemEventEntity)
            .findOneOrFail({
                where: { type: SystemEventType.USER_DISABLED },
                order: { createdAt: 'DESC' },
            });
        expect(event.details).toMatchObject({
            userUuid: leaver.uuid,
            reason: 'Left the lab',
        });
    });

    test('if a user is disabled, should reject their personal API key with code user_disabled', async () => {
        const created = await request(
            'POST',
            '/api-keys',
            getAuthHeaders(leaver),
            {
                name: 'laptop',
                expiresAt: new Date(Date.now() + 30 * DAY_MS).toISOString(),
                rights: AccessGroupRights.READ,
                allProjects: true,
            },
        );
        expect(created.status).toBe(201);
        const { key } = (await created.json()) as CreatedPersonalApiKeyDto;

        const disabled = await disable(leaver);
        const result = (await disabled.json()) as UserDisabledDto;
        expect(result.apiKeyCount).toBe(1);

        const response = await fetch(`${DEFAULT_URL}/files`, {
            headers: keyHeaders(key),
        });
        expect(response.status).toBe(401);
        expect(((await response.json()) as { code?: string }).code).toBe(
            USER_DISABLED_ERROR_CODE,
        );
    });

    test('if an admin enables a user again, should let them sign in and keep their memberships', async () => {
        const groupUuid = await createAccessGroupUsingPost(
            { name: `offboarding_${randomUUID().slice(0, 8)}` },
            colleague,
            [leaver],
        );
        expect(await disable(leaver)).toHaveProperty('status', 200);

        const enabled = await request(
            'POST',
            `/users/${leaver.uuid}/enable`,
            getAuthHeaders(admin),
        );
        expect(enabled.status).toBe(200);

        await startTestSession(leaver);
        expect(await meStatus(leaver)).toMatchObject({ status: 200 });
        expect(
            await database.getRepository(GroupMembershipEntity).exists({
                where: {
                    accessGroup: { uuid: groupUuid },
                    user: { uuid: leaver.uuid },
                },
            }),
        ).toBe(true);
    });

    test('if an admin tries to disable themselves, should refuse', async () => {
        const response = await disable(admin, {}, admin);
        expect(response.status).toBe(400);
    });

    test('if the only other admin is disabled, should not let the last active admin be demoted', async () => {
        const { user: otherAdmin } = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        );
        // admins seeded by other tests must not count
        await database
            .getRepository(UserEntity)
            .createQueryBuilder()
            .update()
            .set({ role: UserRole.USER })
            .where('role = :admin AND uuid NOT IN (:...keep)', {
                admin: UserRole.ADMIN,
                keep: [admin.uuid, otherAdmin.uuid],
            })
            .execute();
        expect(await disable(otherAdmin)).toHaveProperty('status', 200);

        const response = await request(
            'POST',
            '/users/demote',
            getAuthHeaders(admin),
            { email: await emailOf(admin) },
        );
        expect(response.status).toBe(409);
    });

    test('if a user is the only editor of a group, should list the group and hand it over', async () => {
        const groupUuid = await createAccessGroupUsingPost(
            { name: `offboarding_${randomUUID().slice(0, 8)}` },
            leaver,
            [],
        );

        const preview = await request(
            'GET',
            `/users/${leaver.uuid}/offboarding`,
            getAuthHeaders(admin),
        );
        expect(preview.status).toBe(200);
        const { items } = (await preview.json()) as UserOffboardingDto;
        expect(items).toContainEqual(
            expect.objectContaining({
                kind: OwnershipTransferKind.ACCESS_GROUP,
                uuid: groupUuid,
            }),
        );

        const response = await disable(leaver, {
            transfers: [
                {
                    kind: OwnershipTransferKind.ACCESS_GROUP,
                    uuid: groupUuid,
                    toUserUuid: colleague.uuid,
                },
            ],
        });
        expect(response.status).toBe(200);
        expect(
            ((await response.json()) as UserDisabledDto).transferredCount,
        ).toBe(1);

        const membership = await database
            .getRepository(GroupMembershipEntity)
            .findOneOrFail({
                where: {
                    accessGroup: { uuid: groupUuid },
                    user: { uuid: colleague.uuid },
                },
            });
        expect(membership.canEditGroup).toBe(true);
    });

    test('if only the personal group of a user can delete a project, should hand the project over', async () => {
        const projectUuid = await createProjectUsingPost(
            {
                name: `offboarding_${randomUUID().slice(0, 8)}`,
                description: 'Offboarding test project',
                requiredMetadataTypes: [],
                accessGroups: [],
            },
            leaver,
        );

        const response = await disable(leaver, {
            transfers: [
                {
                    kind: OwnershipTransferKind.PROJECT,
                    uuid: projectUuid,
                    toUserUuid: colleague.uuid,
                },
            ],
        });
        expect(response.status).toBe(200);

        const grant = await database
            .getRepository(ProjectAccessEntity)
            .findOneOrFail({
                where: {
                    project: { uuid: projectUuid },
                    accessGroup: {
                        type: AccessGroupType.PRIMARY,
                        memberships: { user: { uuid: colleague.uuid } },
                    },
                },
            });
        expect(grant.rights).toBe(AccessGroupRights.DELETE);
    });

    test('if a transfer names something the user does not own, should refuse and leave the user active', async () => {
        const response = await disable(leaver, {
            transfers: [
                {
                    kind: OwnershipTransferKind.TRIGGER,
                    uuid: randomUUID(),
                    toUserUuid: colleague.uuid,
                },
            ],
        });
        expect(response.status).toBe(400);
        expect(await meStatus(leaver)).toMatchObject({ status: 200 });
    });

    test('if a user is disabled, should not offer them in the user search', async () => {
        expect(await disable(leaver)).toHaveProperty('status', 200);
        const response = await request(
            'GET',
            `/users/search?search=${encodeURIComponent(await emailOf(leaver))}`,
            getAuthHeaders(admin),
        );
        expect(response.status).toBe(200);
        const { users } = (await response.json()) as {
            users: { uuid: string }[];
        };
        expect(users.map((user) => user.uuid)).not.toContain(leaver.uuid);
    });

    const createProject = (owner: UserEntity): Promise<string> =>
        createProjectUsingPost(
            {
                name: `offboarding_${randomUUID().slice(0, 8)}`,
                description: 'Offboarding test project',
                requiredMetadataTypes: [],
                accessGroups: [],
            },
            owner,
        );

    /** A webhook trigger of `owner` in a new mission of `projectUuid`. */
    const createTrigger = async (
        owner: UserEntity,
        projectUuid: string,
        templateRights: AccessGroupRights,
    ): Promise<{ triggerUuid: string; templateUuid: string }> => {
        const missionUuid = await createMissionUsingPost(
            {
                name: `mission_${randomUUID().slice(0, 8)}`,
                projectUUID: projectUuid,
                metadata: {},
                ignoreMissingMetadata: true,
            },
            owner,
        );
        const templateUuid = await createActionUsingPost(
            {
                name: `offboarding-${randomUUID().slice(0, 8)}`,
                description: 'desc',
                accessRights: templateRights,
                dockerImage: 'hello-world',
                maxRuntime: 10,
                cpuCores: 1,
                cpuMemory: 2,
                gpuMemory: 0,
            },
            owner,
        );
        const response = await request(
            'POST',
            '/triggers',
            getAuthHeaders(owner),
            {
                name: `trigger-${randomUUID().slice(0, 8)}`,
                description: 'desc',
                type: TriggerType.WEBHOOK,
                missionUuid,
                templateUuid,
                config: {},
            },
        );
        expect(response.status).toBe(201);
        const { uuid } = (await response.json()) as { uuid: string };
        return { triggerUuid: uuid, templateUuid };
    };

    test('if the same item is transferred twice, should refuse and leave the user active', async () => {
        const projectUuid = await createProject(leaver);
        const transfer = {
            kind: OwnershipTransferKind.PROJECT,
            uuid: projectUuid,
            toUserUuid: colleague.uuid,
        };
        const response = await disable(leaver, {
            transfers: [transfer, { ...transfer, toUserUuid: admin.uuid }],
        });
        expect(response.status).toBe(400);
        expect(await meStatus(leaver)).toMatchObject({ status: 200 });
    });

    test('if the other owner of a project is disabled, should still list the project', async () => {
        const projectUuid = await createProject(leaver);
        await grantProject(colleague, projectUuid, AccessGroupRights.DELETE);
        expect(await disable(colleague)).toHaveProperty('status', 200);

        const preview = await request(
            'GET',
            `/users/${leaver.uuid}/offboarding`,
            getAuthHeaders(admin),
        );
        const { items } = (await preview.json()) as UserOffboardingDto;
        expect(items).toContainEqual(
            expect.objectContaining({
                kind: OwnershipTransferKind.PROJECT,
                uuid: projectUuid,
            }),
        );
    });

    test('if the project and template of a trigger go to the same user, should hand the trigger over too', async () => {
        const projectUuid = await createProject(leaver);
        const { triggerUuid, templateUuid } = await createTrigger(
            leaver,
            projectUuid,
            AccessGroupRights.READ,
        );

        const response = await disable(leaver, {
            transfers: [
                {
                    kind: OwnershipTransferKind.PROJECT,
                    uuid: projectUuid,
                    toUserUuid: colleague.uuid,
                },
                {
                    kind: OwnershipTransferKind.TEMPLATE,
                    uuid: templateUuid,
                    toUserUuid: colleague.uuid,
                },
                {
                    kind: OwnershipTransferKind.TRIGGER,
                    uuid: triggerUuid,
                    toUserUuid: colleague.uuid,
                },
            ],
        });
        expect(response.status).toBe(200);
        const trigger = await database
            .getRepository(ActionTriggerEntity)
            .findOneOrFail({ where: { uuid: triggerUuid } });
        expect(trigger.creatorUuid).toBe(colleague.uuid);
    });

    test('if the template of a trigger needs more rights than the new owner has, should refuse the transfer', async () => {
        const projectUuid = await createProject(leaver);
        await grantProject(colleague, projectUuid, AccessGroupRights.WRITE);
        const { triggerUuid, templateUuid } = await createTrigger(
            leaver,
            projectUuid,
            AccessGroupRights.DELETE,
        );

        const response = await disable(leaver, {
            transfers: [
                {
                    kind: OwnershipTransferKind.TEMPLATE,
                    uuid: templateUuid,
                    toUserUuid: colleague.uuid,
                },
                {
                    kind: OwnershipTransferKind.TRIGGER,
                    uuid: triggerUuid,
                    toUserUuid: colleague.uuid,
                },
            ],
        });
        expect(response.status).toBe(400);
        expect(await meStatus(leaver)).toMatchObject({ status: 200 });
    });

    test('if a template is transferred, should move every version to the personal group of the new owner', async () => {
        const projectUuid = await createProject(leaver);
        const { templateUuid } = await createTrigger(
            leaver,
            projectUuid,
            AccessGroupRights.READ,
        );
        const templates = database.getRepository(ActionTemplateEntity);
        const first = await templates.findOneOrFail({
            where: { uuid: templateUuid },
        });
        await templates.update({ uuid: templateUuid }, { isArchived: true });
        const { uuid: _uuid, ...firstFields } = first;
        const second = await templates.save(
            templates.create({ ...firstFields, version: 2 }),
        );

        const response = await disable(leaver, {
            transfers: [
                {
                    kind: OwnershipTransferKind.TEMPLATE,
                    uuid: second.uuid,
                    toUserUuid: colleague.uuid,
                },
            ],
        });
        expect(response.status).toBe(200);

        const moved = await templates.find({
            where: [{ uuid: templateUuid }, { uuid: second.uuid }],
        });
        expect(moved.map((template) => template.ownerGroupUuid)).toEqual([
            await primaryGroupOf(colleague),
            await primaryGroupOf(colleague),
        ]);
    });

    test('if the new owner is disabled, should refuse the transfer and leave the user active', async () => {
        const projectUuid = await createProject(leaver);
        expect(await disable(colleague)).toHaveProperty('status', 200);

        const response = await disable(leaver, {
            transfers: [
                {
                    kind: OwnershipTransferKind.PROJECT,
                    uuid: projectUuid,
                    toUserUuid: colleague.uuid,
                },
            ],
        });
        expect(response.status).toBe(400);
        expect(await meStatus(leaver)).toMatchObject({ status: 200 });
    });

    test('if a user is disabled, should refuse to promote them to admin', async () => {
        expect(await disable(leaver)).toHaveProperty('status', 200);

        const response = await request(
            'POST',
            '/users/promote',
            getAuthHeaders(admin),
            { email: await emailOf(leaver) },
        );
        expect(response.status).toBe(409);
    });

    test('if a user with a reason of only spaces is disabled, should store no reason', async () => {
        expect(await disable(leaver, { reason: ' '.repeat(3) })).toHaveProperty(
            'status',
            200,
        );
        const stored = await database.getRepository(UserEntity).findOneOrFail({
            where: { uuid: leaver.uuid },
            select: { uuid: true, disabledReason: true },
        });
        expect(stored.disabledReason).toBeNull();
    });

    test('if the only other owner of a project is a custom group of the user, should still list the project', async () => {
        const projectUuid = await createProject(leaver);
        const groupUuid = await createAccessGroupUsingPost(
            { name: `offboarding_${randomUUID().slice(0, 8)}` },
            leaver,
            [],
        );
        await database.getRepository(ProjectAccessEntity).insert({
            rights: AccessGroupRights.DELETE,
            accessGroup: { uuid: groupUuid },
            project: { uuid: projectUuid },
        });

        const preview = await request(
            'GET',
            `/users/${leaver.uuid}/offboarding`,
            getAuthHeaders(admin),
        );
        const { items } = (await preview.json()) as UserOffboardingDto;
        expect(items).toContainEqual(
            expect.objectContaining({
                kind: OwnershipTransferKind.PROJECT,
                uuid: projectUuid,
            }),
        );
    });

    test('if a group and a project of it are transferred together, should grant both', async () => {
        const projectUuid = await createProject(leaver);
        const groupUuid = await createAccessGroupUsingPost(
            { name: `offboarding_${randomUUID().slice(0, 8)}` },
            leaver,
            [],
        );

        const response = await disable(leaver, {
            transfers: [
                {
                    kind: OwnershipTransferKind.ACCESS_GROUP,
                    uuid: groupUuid,
                    toUserUuid: colleague.uuid,
                },
                {
                    kind: OwnershipTransferKind.PROJECT,
                    uuid: projectUuid,
                    toUserUuid: colleague.uuid,
                },
            ],
        });
        expect(response.status).toBe(200);
        expect(
            ((await response.json()) as UserDisabledDto).transferredCount,
        ).toBe(2);
    });

    test('if a non-admin lists group members, should not tell them who is disabled', async () => {
        const groupUuid = await createAccessGroupUsingPost(
            { name: `offboarding_${randomUUID().slice(0, 8)}` },
            colleague,
            [leaver],
        );
        expect(await disable(leaver)).toHaveProperty('status', 200);

        const asColleague = await request(
            'GET',
            `/access-groups/${groupUuid}`,
            getAuthHeaders(colleague),
        );
        expect(asColleague.status).toBe(200);
        const { memberships } = (await asColleague.json()) as {
            memberships: { user: { uuid: string; disabledAt?: string } }[];
        };
        const member = memberships.find(
            (membership) => membership.user.uuid === leaver.uuid,
        );
        expect(member?.user).not.toHaveProperty('disabledAt');

        const asAdmin = await request(
            'GET',
            `/access-groups/${groupUuid}`,
            getAuthHeaders(admin),
        );
        const adminView = (await asAdmin.json()) as {
            memberships: { user: { uuid: string; disabledAt?: string } }[];
        };
        expect(
            adminView.memberships.find(
                (membership) => membership.user.uuid === leaver.uuid,
            )?.user.disabledAt,
        ).toBeTruthy();
    });
});
