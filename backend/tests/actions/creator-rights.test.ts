import { appVersion } from '@/app-version';
import { ActionTriggerDto } from '@kleinkram/api-dto';
import {
    AccessGroupEntity,
    ActionEntity,
    ProjectAccessEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import {
    AccessGroupRights,
    AccessGroupType,
    ActionState,
    TemplateVisibility,
    TriggerEvent,
    TriggerType,
} from '@kleinkram/shared';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../auth/utilities';
import {
    createActionUsingPost,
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

const jsonHeaders = (user: UserEntity): Record<string, string> => ({
    ...getAuthHeaders(user),
    // eslint-disable-next-line @typescript-eslint/naming-convention
    'Content-Type': 'application/json',
});

let counter = 0;
const unique = (label: string): string =>
    `${label}_${String(Date.now())}_${String(++counter)}`;

interface Setup {
    owner: UserEntity;
    creator: UserEntity;
    projectUuid: string;
    missionUuid: string;
    templateUuid: string;
}

/**
 * A mission on which `creator`, an external user, has Write, and a template
 * of the admin `owner` that everyone sees and that needs `templateRights`.
 * Every internal user is a member of the affiliation group, which new
 * projects grant Create to, so the creator is external.
 */
async function setup(
    templateRights: AccessGroupRights = AccessGroupRights.READ,
): Promise<Setup> {
    const { user: owner } = await generateAndFetchDatabaseUser(
        'internal',
        'admin',
    );
    const { user: creator } = await generateAndFetchDatabaseUser(
        'external',
        'user',
    );
    const projectUuid = await createProjectUsingPost(
        {
            name: unique('creator_rights_project'),
            description: 'Creator rights test project',
            requiredMetadataTypes: [],
            accessGroups: [
                { userUuid: creator.uuid, rights: AccessGroupRights.WRITE },
            ],
        },
        owner,
    );
    const missionUuid = await createMissionUsingPost(
        {
            name: unique('creator_rights_mission'),
            projectUUID: projectUuid,
            metadata: {},
            ignoreMissingMetadata: true,
        },
        owner,
    );
    const templateUuid = await createActionUsingPost(
        {
            name: unique('creator-rights-template'),
            description: 'desc',
            accessRights: templateRights,
            visibility: TemplateVisibility.EVERYONE,
            dockerImage: 'hello-world',
            maxRuntime: 10,
            cpuCores: 1,
            cpuMemory: 2,
            gpuMemory: 0,
        },
        owner,
    );
    return { owner, creator, projectUuid, missionUuid, templateUuid };
}

/** Sets the rights the creator's grants give on the project. */
async function setCreatorRights(
    { creator, projectUuid }: Setup,
    rights: AccessGroupRights | undefined,
): Promise<void> {
    const repository = database.getRepository(ProjectAccessEntity);
    const accesses = await repository.find({
        where: {
            project: { uuid: projectUuid },
            accessGroup: { memberships: { user: { uuid: creator.uuid } } },
        },
    });
    expect(accesses.length).toBeGreaterThan(0);
    for (const access of accesses) access.rights = rights ?? access.rights;
    await (rights === undefined
        ? repository.remove(accesses)
        : repository.save(accesses));
}

/** Grants `user` `rights` on the project through their personal group. */
async function grantOnProject(
    { projectUuid }: Setup,
    user: UserEntity,
    rights: AccessGroupRights,
): Promise<void> {
    const group = await database
        .getRepository(AccessGroupEntity)
        .findOneOrFail({
            where: {
                type: AccessGroupType.PRIMARY,
                memberships: { user: { uuid: user.uuid } },
            },
        });
    const repository = database.getRepository(ProjectAccessEntity);
    await repository.save(
        repository.create({
            rights,
            accessGroup: { uuid: group.uuid },
            project: { uuid: projectUuid },
        }),
    );
}

async function createTrigger({
    creator,
    missionUuid,
    templateUuid,
}: Setup): Promise<string> {
    const response = await fetch(`${DEFAULT_URL}/triggers`, {
        method: 'POST',
        headers: jsonHeaders(creator),
        body: JSON.stringify({
            name: unique('creator-rights-trigger'),
            description: 'Triggers on file upload',
            missionUuid,
            templateUuid,
            type: TriggerType.FILE,
            config: { patterns: ['*.txt'], event: [TriggerEvent.UPLOAD] },
        }),
    });
    expect(response.status).toBe(201);
    return ((await response.json()) as ActionTriggerDto).uuid;
}

const readTrigger = (user: UserEntity, uuid: string): Promise<number> =>
    fetch(`${DEFAULT_URL}/triggers/${uuid}`, {
        headers: getAuthHeaders(user),
    }).then((response) => response.status);

const updateTrigger = (user: UserEntity, uuid: string): Promise<number> =>
    fetch(`${DEFAULT_URL}/triggers/${uuid}`, {
        method: 'PATCH',
        headers: jsonHeaders(user),
        body: JSON.stringify({ description: 'changed' }),
    }).then((response) => response.status);

const moveTrigger = (
    user: UserEntity,
    uuid: string,
    missionUuid: string,
): Promise<number> =>
    fetch(`${DEFAULT_URL}/triggers/${uuid}`, {
        method: 'PATCH',
        headers: jsonHeaders(user),
        body: JSON.stringify({ missionUuid }),
    }).then((response) => response.status);

async function readTriggerDto(
    user: UserEntity,
    uuid: string,
): Promise<ActionTriggerDto> {
    const response = await fetch(`${DEFAULT_URL}/triggers/${uuid}`, {
        headers: getAuthHeaders(user),
    });
    expect(response.status).toBe(200);
    return (await response.json()) as ActionTriggerDto;
}

/** A request authenticated with an API key; resolves to the status. */
const keyRequest = (
    apikey: string,
    method: string,
    path: string,
    body?: unknown,
): Promise<number> =>
    fetch(`${DEFAULT_URL}${path}`, {
        method,
        headers: {
            // eslint-disable-next-line @typescript-eslint/naming-convention
            'x-api-key': apikey,
            // eslint-disable-next-line @typescript-eslint/naming-convention
            'kleinkram-client-version': appVersion,
            // eslint-disable-next-line @typescript-eslint/naming-convention
            'Content-Type': 'application/json',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }).then((response) => response.status);

const deleteTrigger = (user: UserEntity, uuid: string): Promise<number> =>
    fetch(`${DEFAULT_URL}/triggers/${uuid}`, {
        method: 'DELETE',
        headers: getAuthHeaders(user),
    }).then((response) => response.status);

async function listTriggers(user: UserEntity): Promise<ActionTriggerDto[]> {
    const response = await fetch(`${DEFAULT_URL}/triggers`, {
        headers: getAuthHeaders(user),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as
        ActionTriggerDto[] | { data: ActionTriggerDto[] };
    return Array.isArray(body) ? body : body.data;
}

async function listedTriggers(user: UserEntity): Promise<string[]> {
    const triggers = await listTriggers(user);
    return triggers.map((t) => t.uuid);
}

describe('Creator rights on triggers', () => {
    setupDatabaseHooks();

    test('should let the creator with Write update and delete their trigger', async () => {
        const context = await setup();
        const trigger = await createTrigger(context);

        expect(await updateTrigger(context.creator, trigger)).toBe(200);
        expect(await deleteTrigger(context.creator, trigger)).toBe(200);
    }, 30_000);

    test('if the creator lost access, they can neither see, update nor delete their trigger', async () => {
        const context = await setup();
        const trigger = await createTrigger(context);
        await setCreatorRights(context, undefined);

        expect(await readTrigger(context.creator, trigger)).toBe(403);
        expect(await listedTriggers(context.creator)).not.toContain(trigger);
        expect(await updateTrigger(context.creator, trigger)).toBe(403);
        expect(await deleteTrigger(context.creator, trigger)).toBe(403);
    }, 30_000);

    test('if the creator only has Read, they can see but not change their trigger', async () => {
        const context = await setup();
        const trigger = await createTrigger(context);
        await setCreatorRights(context, AccessGroupRights.READ);

        expect(await readTrigger(context.creator, trigger)).toBe(200);
        expect(await updateTrigger(context.creator, trigger)).toBe(403);
        expect(await deleteTrigger(context.creator, trigger)).toBe(403);
    }, 30_000);

    test('should let a user with Delete delete, but not update, the trigger of another user', async () => {
        const context = await setup();
        const trigger = await createTrigger(context);
        const { user: maintainer } = await generateAndFetchDatabaseUser(
            'external',
            'user',
        );
        await grantOnProject(context, maintainer, AccessGroupRights.DELETE);

        expect(await updateTrigger(maintainer, trigger)).toBe(403);
        expect(await deleteTrigger(maintainer, trigger)).toBe(200);
    }, 30_000);

    test('should not let a user with Write delete the trigger of another user', async () => {
        const context = await setup();
        const trigger = await createTrigger(context);
        const { user: colleague } = await generateAndFetchDatabaseUser(
            'external',
            'user',
        );
        await grantOnProject(context, colleague, AccessGroupRights.WRITE);

        expect(await deleteTrigger(colleague, trigger)).toBe(403);
    }, 30_000);

    test('if the creator has no Write on the target mission, they cannot move their trigger there', async () => {
        const context = await setup();
        const trigger = await createTrigger(context);
        // a project of its own, which grants the creator nothing
        const otherProject = await createProjectUsingPost(
            {
                name: unique('creator_rights_target'),
                description: 'Creator rights test project',
                requiredMetadataTypes: [],
            },
            context.owner,
        );
        const target = await createMissionUsingPost(
            {
                name: unique('creator_rights_target_mission'),
                projectUUID: otherProject,
                metadata: {},
                ignoreMissingMetadata: true,
            },
            context.owner,
        );

        expect(await moveTrigger(context.creator, trigger, target)).toBe(403);

        const stored = await readTriggerDto(context.creator, trigger);
        expect(stored.missionUuid).toBe(context.missionUuid);
    }, 30_000);

    test('should let the creator with Write on both missions move their trigger', async () => {
        const context = await setup();
        const trigger = await createTrigger(context);
        const target = await createMissionUsingPost(
            {
                name: unique('creator_rights_target_mission'),
                projectUUID: context.projectUuid,
                metadata: {},
                ignoreMissingMetadata: true,
            },
            context.owner,
        );

        expect(await moveTrigger(context.creator, trigger, target)).toBe(200);

        const stored = await readTriggerDto(context.creator, trigger);
        expect(stored.missionUuid).toBe(target);
    }, 30_000);

    test('if an API key is scoped to another mission, it cannot delete the trigger', async () => {
        const context = await setup();
        const trigger = await createTrigger(context);
        const otherMission = await createMissionUsingPost(
            {
                name: unique('creator_rights_other_mission'),
                projectUUID: context.projectUuid,
                metadata: {},
                ignoreMissingMetadata: true,
            },
            context.owner,
        );
        // the key's owner is an admin, the key itself has Delete elsewhere
        const apiKey = await createActionApiKey({
            missionUuid: otherMission,
            userUuid: context.owner.uuid,
            rights: AccessGroupRights.DELETE,
        });

        const response = await fetch(`${DEFAULT_URL}/triggers/${trigger}`, {
            method: 'DELETE',
            headers: {
                // eslint-disable-next-line @typescript-eslint/naming-convention
                'x-api-key': apiKey.apikey,
                // eslint-disable-next-line @typescript-eslint/naming-convention
                'kleinkram-client-version': appVersion,
            },
        });

        expect(response.status).toBe(403);
    }, 30_000);

    test('if an API key of the creator only has Read, it can neither update nor delete the trigger', async () => {
        const context = await setup();
        const trigger = await createTrigger(context);
        const apiKey = await createActionApiKey({
            missionUuid: context.missionUuid,
            userUuid: context.creator.uuid,
            rights: AccessGroupRights.READ,
        });

        expect(
            await keyRequest(apiKey.apikey, 'PATCH', `/triggers/${trigger}`, {
                description: 'changed',
            }),
        ).toBe(403);
        expect(
            await keyRequest(apiKey.apikey, 'DELETE', `/triggers/${trigger}`),
        ).toBe(403);
    }, 30_000);

    test('if an API key has Write on its mission, it cannot move the trigger out of it', async () => {
        const context = await setup();
        const trigger = await createTrigger(context);
        const target = await createMissionUsingPost(
            {
                name: unique('creator_rights_target_mission'),
                projectUUID: context.projectUuid,
                metadata: {},
                ignoreMissingMetadata: true,
            },
            context.owner,
        );
        const apiKey = await createActionApiKey({
            missionUuid: context.missionUuid,
            userUuid: context.creator.uuid,
            rights: AccessGroupRights.WRITE,
        });

        expect(
            await keyRequest(apiKey.apikey, 'PATCH', `/triggers/${trigger}`, {
                missionUuid: target,
            }),
        ).toBe(403);
        const stored = await readTriggerDto(context.creator, trigger);
        expect(stored.missionUuid).toBe(context.missionUuid);
    }, 30_000);

    test('should return the project of the mission with the trigger', async () => {
        const context = await setup();
        const trigger = await createTrigger(context);

        const response = await fetch(`${DEFAULT_URL}/triggers/${trigger}`, {
            headers: getAuthHeaders(context.creator),
        });
        expect(response.status).toBe(200);
        const dto = (await response.json()) as ActionTriggerDto;
        expect(dto.projectUuid).toBe(context.projectUuid);

        const listed = await listTriggers(context.creator);
        expect(listed.find((t) => t.uuid === trigger)?.projectUuid).toBe(
            context.projectUuid,
        );
    }, 30_000);
});

async function launchAction(
    { creator, missionUuid, templateUuid }: Setup,
    state: ActionState,
): Promise<string> {
    await createMockWorker(unique('creator-rights-worker'));
    const response = await fetch(`${DEFAULT_URL}/actions`, {
        method: 'POST',
        headers: jsonHeaders(creator),
        body: JSON.stringify({
            missionUUID: missionUuid,
            templateUUID: templateUuid,
        }),
    });
    expect(response.status).toBe(201);
    const { actionUUID } = (await response.json()) as { actionUUID: string };
    await database
        .getRepository(ActionEntity)
        .update({ uuid: actionUUID }, { state });
    return actionUUID;
}

const cancelAction = (user: UserEntity, uuid: string): Promise<number> =>
    fetch(`${DEFAULT_URL}/actions/${uuid}/cancel`, {
        method: 'POST',
        headers: getAuthHeaders(user),
    }).then((response) => response.status);

const deleteAction = (user: UserEntity, uuid: string): Promise<number> =>
    fetch(`${DEFAULT_URL}/actions/${uuid}`, {
        method: 'DELETE',
        headers: getAuthHeaders(user),
    }).then((response) => response.status);

describe('Creator rights on actions', () => {
    setupDatabaseHooks();

    test('should let the creator with Write delete their finished action', async () => {
        const context = await setup();
        const action = await launchAction(context, ActionState.DONE);

        expect(await deleteAction(context.creator, action)).toBe(200);
    }, 30_000);

    test('if the creator lost access, they can neither stop nor delete their action', async () => {
        const context = await setup();
        const pending = await launchAction(context, ActionState.PENDING);
        const done = await launchAction(context, ActionState.DONE);
        await setCreatorRights(context, undefined);

        expect(await cancelAction(context.creator, pending)).toBe(403);
        expect(await deleteAction(context.creator, done)).toBe(403);
    }, 30_000);

    test('if the creator only has Read, they can neither stop nor delete their action', async () => {
        const context = await setup();
        const pending = await launchAction(context, ActionState.PENDING);
        const done = await launchAction(context, ActionState.DONE);
        await setCreatorRights(context, AccessGroupRights.READ);

        expect(await cancelAction(context.creator, pending)).toBe(403);
        expect(await deleteAction(context.creator, done)).toBe(403);
    }, 30_000);

    test('if the template needs Delete and the creator only has Write, they cannot delete their action', async () => {
        const context = await setup(AccessGroupRights.DELETE);
        await setCreatorRights(context, AccessGroupRights.DELETE);
        const done = await launchAction(context, ActionState.DONE);
        await setCreatorRights(context, AccessGroupRights.WRITE);

        expect(await deleteAction(context.creator, done)).toBe(403);
    }, 30_000);
});
