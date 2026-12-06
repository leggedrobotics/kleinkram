import { ActionTriggerDto, CreateActionTriggerDto } from '@kleinkram/api-dto';
import { ActionTriggerEntity } from '@kleinkram/backend-common';
import { AccessGroupRights, TriggerType } from '@kleinkram/shared';
import { QueryFailedError } from 'typeorm';
import { DEFAULT_URL } from '../auth/utilities';
import {
    createActionUsingPost,
    createMissionUsingPost,
    getAuthHeaders,
} from '../utils/api-calls';
import { database } from '../utils/database-utilities';
import {
    setupDatabaseHooks,
    setupTestEnvironment,
} from '../utils/test-helpers';

const CHECK_VIOLATION = '23514';

const jsonHeaders = (
    user: Parameters<typeof getAuthHeaders>[0],
): Record<string, string> => ({
    // eslint-disable-next-line @typescript-eslint/naming-convention
    'Content-Type': 'application/json',
    ...getAuthHeaders(user),
});

const setup = async () => {
    const environment = await setupTestEnvironment(
        'trigger-scope@leggedrobotics.com',
        'Trigger Scope User',
    );
    const templateUuid = await createActionUsingPost(
        {
            name: 'Trigger-Scope-Action',
            description: 'desc',
            accessRights: AccessGroupRights.READ,
            dockerImage: 'hello-world',
            maxRuntime: 10,
            cpuCores: 1,
            cpuMemory: 2,
            gpuMemory: 0,
        },
        environment.user,
    );
    const row = {
        name: 'scope-trigger',
        description: 'desc',
        templateUuid,
        type: TriggerType.WEBHOOK,
        config: {},
        creatorUuid: environment.user.uuid,
    };
    return { ...environment, templateUuid, row };
};

const expectCheckViolation = async (promise: Promise<unknown>) => {
    await expect(promise).rejects.toThrow(QueryFailedError);
    await expect(promise).rejects.toMatchObject({ code: CHECK_VIOLATION });
};

describe('Action Trigger Scope', () => {
    setupDatabaseHooks();

    test('should reject a trigger with neither a mission nor a project', async () => {
        const { row } = await setup();
        const repository = database.getRepository(ActionTriggerEntity);

        await expectCheckViolation(repository.insert(row));
        expect(await repository.count()).toBe(0);
    }, 30_000);

    test('should reject a trigger with both a mission and a project', async () => {
        const { row, missionUuid, projectUuid } = await setup();
        const repository = database.getRepository(ActionTriggerEntity);

        await expectCheckViolation(
            repository.insert({ ...row, missionUuid, projectUuid }),
        );
        expect(await repository.count()).toBe(0);
    }, 30_000);

    test('should store a trigger with only a mission or only a project', async () => {
        const { row, missionUuid, projectUuid } = await setup();
        const repository = database.getRepository(ActionTriggerEntity);

        await repository.insert({ ...row, missionUuid });
        await repository.insert({ ...row, name: 'project', projectUuid });
        expect(await repository.count()).toBe(2);
    }, 30_000);

    test('should create, move and delete a mission trigger through the API', async () => {
        const { user, missionUuid, projectUuid, templateUuid } = await setup();
        const otherMissionUuid = await createMissionUsingPost(
            {
                name: 'other_mission',
                projectUUID: projectUuid,
                metadata: {},
                ignoreMissingMetadata: true,
            },
            user,
        );

        const createDto: CreateActionTriggerDto = {
            name: 'Scope-Webhook',
            description: 'desc',
            missionUuid,
            templateUuid,
            type: TriggerType.WEBHOOK,
            config: {},
        };
        const createResponse = await fetch(`${DEFAULT_URL}/triggers`, {
            method: 'POST',
            headers: jsonHeaders(user),
            body: JSON.stringify(createDto),
        });
        expect(createResponse.status).toBe(201);
        const created = (await createResponse.json()) as ActionTriggerDto;

        const moveResponse = await fetch(
            `${DEFAULT_URL}/triggers/${created.uuid}`,
            {
                method: 'PATCH',
                headers: jsonHeaders(user),
                body: JSON.stringify({ missionUuid: otherMissionUuid }),
            },
        );
        expect(moveResponse.status).toBe(200);

        const stored = await database
            .getRepository(ActionTriggerEntity)
            .findOneByOrFail({ uuid: created.uuid });
        expect(stored.missionUuid).toBe(otherMissionUuid);
        expect(stored.projectUuid).toBeNull();

        const deleteResponse = await fetch(
            `${DEFAULT_URL}/triggers/${created.uuid}`,
            { method: 'DELETE', headers: getAuthHeaders(user) },
        );
        expect(deleteResponse.status).toBe(200);
    }, 30_000);
});
