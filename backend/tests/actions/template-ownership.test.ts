import { appVersion } from '@/app-version';
import {
    ActionTemplateDto,
    ActionTemplatesDto,
    CreatedPersonalApiKeyDto,
    TemplateOwnerOptionsDto,
} from '@kleinkram/api-dto';
import {
    AccessGroupEntity,
    ActionTemplateEntity,
    ProjectAccessEntity,
    TemplateAccessService,
    UserEntity,
} from '@kleinkram/backend-common';
import {
    AccessGroupRights,
    AccessGroupType,
    TemplateOwnerKind,
    TemplateVisibility,
} from '@kleinkram/shared';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../auth/utilities';
import {
    createAccessGroupUsingPost,
    createMissionUsingPost,
    createProjectUsingPost,
    getAuthHeaders,
} from '../utils/api-calls';
import { database } from '../utils/database-utilities';
import {
    createActionApiKey,
    createMockWorker,
    setupDatabaseHooks,
} from '../utils/test-helpers';

const send = (
    method: string,
    path: string,
    user: UserEntity,
    body?: unknown,
): Promise<Response> =>
    fetch(`${DEFAULT_URL}${path}`, {
        method,
        headers: {
            // eslint-disable-next-line @typescript-eslint/naming-convention
            'Content-Type': 'application/json',
            ...getAuthHeaders(user),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

const templateFields = {
    description: 'desc',
    accessRights: AccessGroupRights.READ,
    dockerImage: 'hello-world',
    maxRuntime: 1,
    cpuCores: 1,
    cpuMemory: 2,
    gpuMemory: -1,
};

const createTemplate = async (
    user: UserEntity,
    name: string,
    extra: Record<string, unknown> = {},
): Promise<ActionTemplateDto> => {
    const response = await send('POST', '/templates', user, {
        name,
        ...templateFields,
        ...extra,
    });
    expect(response.status).toBe(201);
    return (await response.json()) as ActionTemplateDto;
};

const listTemplates = async (
    user: UserEntity,
): Promise<ActionTemplateDto[]> => {
    const response = await send('GET', '/templates?take=100', user);
    expect(response.status).toBe(200);
    return ((await response.json()) as ActionTemplatesDto).data;
};

const ownerSeenBy = async (
    name: string,
    user: UserEntity,
): Promise<ActionTemplateDto['owner'] | undefined> => {
    const templates = await listTemplates(user);
    return templates.find((listed) => listed.name === name)?.owner;
};

const internalUser = async (): Promise<UserEntity> => {
    const { user } = await generateAndFetchDatabaseUser('internal', 'user');
    return user;
};

const externalUser = async (): Promise<UserEntity> => {
    const { user } = await generateAndFetchDatabaseUser('external', 'user');
    return user;
};

const primaryGroupOf = (user: UserEntity): Promise<AccessGroupEntity> =>
    database
        .getRepository(AccessGroupEntity)
        .createQueryBuilder('group')
        .innerJoin('group.memberships', 'membership')
        .where('group.type = :type', { type: AccessGroupType.PRIMARY })
        .andWhere('membership.userUuid = :uuid', { uuid: user.uuid })
        .getOneOrFail();

/** Grant `user` `rights` on the project through their primary group. */
const grantProject = async (
    user: UserEntity,
    projectUuid: string,
    rights: AccessGroupRights,
): Promise<void> => {
    const group = await primaryGroupOf(user);
    await database.getRepository(ProjectAccessEntity).save({
        project: { uuid: projectUuid },
        accessGroup: { uuid: group.uuid },
        rights,
    });
};

const createProject = (user: UserEntity, name: string): Promise<string> =>
    createProjectUsingPost(
        { name, description: 'desc', requiredMetadataTypes: [] },
        user,
    );

describe('Template Ownership', () => {
    setupDatabaseHooks();

    test('should give a new template to its creator alone and keep it hidden from others', async () => {
        const creator = await internalUser();
        const other = await externalUser();

        const template = await createTemplate(creator, 'personal-template');

        const primaryGroup = await primaryGroupOf(creator);
        expect(template.owner).toEqual({
            kind: TemplateOwnerKind.GROUP,
            uuid: primaryGroup.uuid,
            name: creator.name,
            groupType: AccessGroupType.PRIMARY,
        });
        expect(template.visibility).toBe(TemplateVisibility.OWNER);
        expect(template.canEdit).toBe(true);
        const othersList = await listTemplates(other);
        expect(othersList.map((listed) => listed.name)).not.toContain(
            'personal-template',
        );
    });

    test('should show a template visible to everyone to every user without letting them edit it', async () => {
        const creator = await internalUser();
        const other = await externalUser();
        await createTemplate(creator, 'shared-template', {
            visibility: TemplateVisibility.EVERYONE,
        });

        const othersList = await listTemplates(other);
        const listed = othersList.find(
            (template) => template.name === 'shared-template',
        );

        expect(listed?.canEdit).toBe(false);
    });

    test('should let every member of the owning group save a version', async () => {
        const creator = await internalUser();
        const member = await internalUser();
        const groupUuid = await createAccessGroupUsingPost(
            { name: 'perception-team' },
            creator,
            [member],
        );
        const template = await createTemplate(creator, 'team-template', {
            ownerGroupUuid: groupUuid,
        });

        const response = await send(
            'POST',
            `/templates/${template.uuid}/versions`,
            member,
            { uuid: template.uuid, name: template.name, ...templateFields },
        );

        expect(response.status).toBe(201);
        const version = (await response.json()) as ActionTemplateDto;
        expect(version.owner?.uuid).toBe(groupUuid);
        expect(version.visibility).toBe(TemplateVisibility.OWNER);
    });

    test('should refuse to give a new template to a group the creator is not a member of', async () => {
        const groupOwner = await internalUser();
        const creator = await internalUser();
        const groupUuid = await createAccessGroupUsingPost(
            { name: 'foreign-team' },
            groupOwner,
            [],
        );

        const response = await send('POST', '/templates', creator, {
            name: 'foreign-template',
            ...templateFields,
            ownerGroupUuid: groupUuid,
        });

        expect(response.status).toBe(403);
    });

    test('should let users with Write on the owning project maintain it, but not users with Read', async () => {
        const creator = await internalUser();
        const writer = await externalUser();
        const reader = await externalUser();
        const projectUuid = await createProject(creator, 'owning-project');
        await grantProject(writer, projectUuid, AccessGroupRights.WRITE);
        await grantProject(reader, projectUuid, AccessGroupRights.READ);
        const template = await createTemplate(creator, 'project-template', {
            ownerProjectUuid: projectUuid,
        });

        const readerList = await listTemplates(reader);
        const writerList = await listTemplates(writer);
        const readerView = readerList.find(
            (listed) => listed.name === 'project-template',
        );
        const writerView = writerList.find(
            (listed) => listed.name === 'project-template',
        );

        expect(template.owner?.kind).toBe(TemplateOwnerKind.PROJECT);
        expect(readerView?.canEdit).toBe(false);
        expect(writerView?.canEdit).toBe(true);
    });

    test('if a template visible to everyone is owned by a project the caller cannot read, should hide the project', async () => {
        const creator = await internalUser();
        const reader = await externalUser();
        const outsider = await externalUser();
        const { user: admin } = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        );
        const projectUuid = await createProject(creator, 'private-owner');
        await grantProject(reader, projectUuid, AccessGroupRights.READ);
        await createTemplate(creator, 'private-owner-template', {
            ownerProjectUuid: projectUuid,
            visibility: TemplateVisibility.EVERYONE,
        });

        expect(await ownerSeenBy('private-owner-template', outsider)).toEqual({
            kind: TemplateOwnerKind.PROJECT,
            uuid: null,
            name: null,
        });
        const named = {
            kind: TemplateOwnerKind.PROJECT,
            uuid: projectUuid,
            name: 'private-owner',
        };
        expect(await ownerSeenBy('private-owner-template', reader)).toEqual(
            named,
        );
        expect(await ownerSeenBy('private-owner-template', admin)).toEqual(
            named,
        );
    });

    test('should move every version to the new owner when a maintainer of both changes it', async () => {
        const creator = await internalUser();
        const projectUuid = await createProject(creator, 'target-project');
        const template = await createTemplate(creator, 'moving-template');
        await send('POST', `/templates/${template.uuid}/versions`, creator, {
            uuid: template.uuid,
            name: template.name,
            ...templateFields,
        });

        const response = await send(
            'PUT',
            `/templates/${template.uuid}/owner`,
            creator,
            { ownerProjectUuid: projectUuid },
        );

        expect(response.status).toBe(200);
        const versions = await database
            .getRepository(ActionTemplateEntity)
            .findBy({ name: 'moving-template' });
        expect(versions).toHaveLength(2);
        for (const version of versions) {
            expect(version.ownerProjectUuid).toBe(projectUuid);
            expect(version.ownerGroupUuid).toBeNull();
        }
    });

    test('should refuse to change the owner to a project the caller has no Write on', async () => {
        const creator = await internalUser();
        const projectOwner = await internalUser();
        const projectUuid = await createProject(
            projectOwner,
            'foreign-project',
        );
        await grantProject(creator, projectUuid, AccessGroupRights.READ);
        const template = await createTemplate(creator, 'stuck-template');

        const response = await send(
            'PUT',
            `/templates/${template.uuid}/owner`,
            creator,
            { ownerProjectUuid: projectUuid },
        );

        expect(response.status).toBe(403);
    });

    test('should refuse to change the visibility for a user who does not maintain the template', async () => {
        const creator = await internalUser();
        const other = await externalUser();
        const template = await createTemplate(creator, 'visible-template', {
            visibility: TemplateVisibility.EVERYONE,
        });

        const response = await send(
            'PUT',
            `/templates/${template.uuid}/visibility`,
            other,
            { visibility: TemplateVisibility.OWNER },
        );

        expect(response.status).toBe(403);
    });

    test('should answer 404 for the versions of a template the caller cannot see', async () => {
        const creator = await internalUser();
        const other = await externalUser();
        const template = await createTemplate(creator, 'hidden-template');

        const response = await send(
            'GET',
            `/templates/${template.uuid}/revisions`,
            other,
        );

        expect(response.status).toBe(404);
    });

    test('should refuse to launch a hidden template on a mission the caller may write to', async () => {
        const creator = await internalUser();
        const launcher = await externalUser();
        await createMockWorker();
        const projectUuid = await createProject(creator, 'launch-project');
        const missionUuid = await createMissionUsingPost(
            {
                name: 'launch-mission',
                projectUUID: projectUuid,
                metadata: {},
                ignoreMissingMetadata: true,
            },
            creator,
        );
        await grantProject(launcher, projectUuid, AccessGroupRights.WRITE);
        const template = await createTemplate(creator, 'private-template');

        const response = await send('POST', '/actions', launcher, {
            missionUUID: missionUuid,
            templateUUID: template.uuid,
        });

        expect(response.status).toBe(403);
    });

    test('should list the primary group first and the projects with Write as owner options', async () => {
        const user = await internalUser();
        const projectUuid = await createProject(user, 'option-project');

        const response = await send('GET', '/templates/owner-options', user);

        expect(response.status).toBe(200);
        const { owners } = (await response.json()) as TemplateOwnerOptionsDto;
        expect(owners[0]?.groupType).toBe(AccessGroupType.PRIMARY);
        expect(owners).toContainEqual({
            kind: TemplateOwnerKind.PROJECT,
            uuid: projectUuid,
            name: 'option-project',
        });
    });

    test('if the owning group is deleted, only admins maintain the template', async () => {
        const creator = await internalUser();
        const groupUuid = await createAccessGroupUsingPost(
            { name: 'short-lived-team' },
            creator,
            [],
        );
        const template = await createTemplate(creator, 'orphan-template', {
            ownerGroupUuid: groupUuid,
        });

        await database.getRepository(AccessGroupEntity).delete(groupUuid);

        const stored = await database
            .getRepository(ActionTemplateEntity)
            .findOneByOrFail({ uuid: template.uuid });
        const templateAccess = new TemplateAccessService(database);
        expect(stored.ownerGroupUuid).toBeNull();
        expect(await templateAccess.canMaintain(creator, stored)).toBe(false);
    });

    test("if an admin lists templates with a personal API key, should hide other owners' templates", async () => {
        const creator = await internalUser();
        const { user: admin } = await generateAndFetchDatabaseUser(
            'external',
            'admin',
        );
        await createTemplate(creator, 'hidden-from-admin-key');

        const keyResponse = await send('POST', '/api-keys', admin, {
            name: 'admin key',
            expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
            rights: AccessGroupRights.READ,
            allProjects: true,
        });
        expect(keyResponse.status).toBe(201);
        const { key } = (await keyResponse.json()) as CreatedPersonalApiKeyDto;
        const response = await fetch(`${DEFAULT_URL}/templates?take=100`, {
            headers: {
                // eslint-disable-next-line @typescript-eslint/naming-convention
                'kleinkram-client-version': appVersion,
                // eslint-disable-next-line @typescript-eslint/naming-convention
                'x-api-key': key,
            },
        });
        expect(response.status).toBe(200);
        const listed = ((await response.json()) as ActionTemplatesDto).data;

        expect(listed.map((template) => template.name)).not.toContain(
            'hidden-from-admin-key',
        );
        const adminList = await listTemplates(admin);
        expect(adminList.map((template) => template.name)).toContain(
            'hidden-from-admin-key',
        );
    });

    test("if an action of an admin lists templates, should hide other owners' templates", async () => {
        const creator = await internalUser();
        const { user: admin } = await generateAndFetchDatabaseUser(
            'external',
            'admin',
        );
        await createTemplate(creator, 'hidden-from-admin-action');
        const projectUuid = await createProject(admin, 'admin-key-project');
        const missionUuid = await createMissionUsingPost(
            {
                name: 'admin-key-mission',
                projectUUID: projectUuid,
                metadata: {},
                ignoreMissingMetadata: true,
            },
            admin,
        );
        const { apikey } = await createActionApiKey({
            missionUuid,
            userUuid: admin.uuid,
            rights: AccessGroupRights.READ,
        });

        const response = await fetch(`${DEFAULT_URL}/templates?take=100`, {
            headers: {
                // eslint-disable-next-line @typescript-eslint/naming-convention
                'kleinkram-client-version': appVersion,
                // eslint-disable-next-line @typescript-eslint/naming-convention
                'x-api-key': apikey,
            },
        });
        expect(response.status).toBe(200);
        const listed = ((await response.json()) as ActionTemplatesDto).data;

        expect(listed.map((template) => template.name)).not.toContain(
            'hidden-from-admin-action',
        );
    });

    test('if an action API key of a maintainer changes the template, should refuse it', async () => {
        const creator = await internalUser();
        const projectUuid = await createProject(creator, 'key-project');
        const missionUuid = await createMissionUsingPost(
            {
                name: 'key-mission',
                projectUUID: projectUuid,
                metadata: {},
                ignoreMissingMetadata: true,
            },
            creator,
        );
        const template = await createTemplate(creator, 'key-template');
        const { apikey } = await createActionApiKey({
            missionUuid,
            userUuid: creator.uuid,
            rights: AccessGroupRights.DELETE,
        });

        const response = await fetch(
            `${DEFAULT_URL}/templates/${template.uuid}/visibility`,
            {
                method: 'PUT',
                headers: {
                    // eslint-disable-next-line @typescript-eslint/naming-convention
                    'Content-Type': 'application/json',
                    // eslint-disable-next-line @typescript-eslint/naming-convention
                    'x-api-key': apikey,
                    // eslint-disable-next-line @typescript-eslint/naming-convention
                    'kleinkram-client-version': appVersion,
                },
                body: JSON.stringify({
                    visibility: TemplateVisibility.EVERYONE,
                }),
            },
        );

        expect(response.status).toBe(401);
        const stored = await database
            .getRepository(ActionTemplateEntity)
            .findOneByOrFail({ uuid: template.uuid });
        expect(stored.visibility).toBe(TemplateVisibility.OWNER);
    });

    test('if the visibility changes while a version is saved, should give the new version the new visibility', async () => {
        const creator = await internalUser();
        const template = await createTemplate(creator, 'racing-template');

        const [versionResponse] = await Promise.all([
            send('POST', `/templates/${template.uuid}/versions`, creator, {
                ...templateFields,
                uuid: template.uuid,
                name: 'racing-template',
            }),
            send('PUT', `/templates/${template.uuid}/visibility`, creator, {
                visibility: TemplateVisibility.EVERYONE,
            }),
        ]);

        expect(versionResponse.status).toBe(201);
        const versions = await database
            .getRepository(ActionTemplateEntity)
            .findBy({ name: 'racing-template' });
        expect(versions.map((version) => version.visibility)).toEqual([
            TemplateVisibility.EVERYONE,
            TemplateVisibility.EVERYONE,
        ]);
    });
});
