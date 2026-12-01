import { UserEntity } from '@kleinkram/backend-common';
import { ActionTriggerEntity } from '@kleinkram/backend-common/entities/action/action-trigger.entity';
import { AccessGroupRights, TriggerType } from '@kleinkram/shared';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../auth/utilities';
import {
    createActionUsingPost,
    createMissionUsingPost,
    createProjectUsingPost,
    HeaderCreator,
} from '../utils/api-calls';
import { database } from '../utils/database-utilities';
import { setupDatabaseHooks } from '../utils/test-helpers';

const expectNameTaken = async (
    response: Response,
    name: string,
): Promise<void> => {
    expect(response.status).toBe(409);
    const { message } = (await response.json()) as { message: string };
    expect(message).toBe(
        `A trigger named "${name}" already exists in this mission`,
    );
};

describe('Trigger Names', () => {
    setupDatabaseHooks();

    let user: UserEntity;
    let missionUuid: string;
    let otherMissionUuid: string;
    let templateUuid: string;

    beforeEach(async () => {
        ({ user } = await generateAndFetchDatabaseUser('internal', 'admin'));

        const projectUuid = await createProjectUsingPost(
            {
                name: 'test_project',
                description: 'desc',
                requiredMetadataTypes: [],
                accessGroups: [],
            },
            user,
        );
        const createMission = (name: string): Promise<string> =>
            createMissionUsingPost(
                {
                    name,
                    projectUUID: projectUuid,
                    metadata: {},
                    ignoreMissingMetadata: true,
                },
                user,
            );
        missionUuid = await createMission('test_mission');
        otherMissionUuid = await createMission('other_mission');

        templateUuid = await createActionUsingPost(
            {
                name: 'Test-Action',
                description: 'desc',
                accessRights: AccessGroupRights.READ,
                dockerImage: 'hello-world',
                maxRuntime: 10,
                cpuCores: 1,
                cpuMemory: 2,
                gpuMemory: 0,
            },
            user,
        );
    });

    const send = (
        method: string,
        path: string,
        body: Record<string, unknown>,
    ): Promise<Response> => {
        const headers = new HeaderCreator(user);
        headers.addHeader('Content-Type', 'application/json');
        return fetch(`${DEFAULT_URL}/triggers${path}`, {
            method,
            headers: headers.getHeaders(),
            body: JSON.stringify(body),
        });
    };

    const postTrigger = (
        name: string,
        mission = missionUuid,
    ): Promise<Response> =>
        send('POST', '', {
            name,
            description: 'desc',
            type: TriggerType.WEBHOOK,
            missionUuid: mission,
            templateUuid,
            config: {},
        });

    const createTrigger = async (
        name: string,
        mission = missionUuid,
    ): Promise<string> => {
        const response = await postTrigger(name, mission);
        expect(response.status).toBe(201);
        return ((await response.json()) as { uuid: string }).uuid;
    };

    test('should reject a second trigger with the same name in a mission', async () => {
        await createTrigger('nightly');

        await expectNameTaken(await postTrigger('nightly'), 'nightly');
    });

    test('should allow the same name in another mission', async () => {
        await createTrigger('nightly');
        await createTrigger('nightly', otherMissionUuid);
    });

    test('should allow the name of a deleted trigger', async () => {
        const uuid = await createTrigger('nightly');
        const response = await send('DELETE', `/${uuid}`, {});
        expect(response.ok).toBe(true);

        await createTrigger('nightly');
    });

    test('should create only one of two triggers sent at the same time', async () => {
        const responses = await Promise.all(
            Array.from({ length: 5 }, () => postTrigger('nightly')),
        );

        const statuses = responses.map((response) => response.status);
        expect(statuses.filter((status) => status === 201)).toHaveLength(1);
        expect(statuses.filter((status) => status === 409)).toHaveLength(4);
    });

    test('should reject renaming a trigger to a taken name', async () => {
        await createTrigger('nightly');
        const uuid = await createTrigger('weekly');

        await expectNameTaken(
            await send('PATCH', `/${uuid}`, { name: 'nightly' }),
            'nightly',
        );
    });

    test('should reject moving a trigger to a mission where its name is taken', async () => {
        await createTrigger('nightly', otherMissionUuid);
        const uuid = await createTrigger('nightly');

        await expectNameTaken(
            await send('PATCH', `/${uuid}`, { missionUuid: otherMissionUuid }),
            'nightly',
        );
    });

    test('should move a trigger to another mission', async () => {
        const uuid = await createTrigger('nightly');

        const response = await send('PATCH', `/${uuid}`, {
            missionUuid: otherMissionUuid,
        });
        expect(response.status).toBe(200);

        const trigger = await database
            .getRepository(ActionTriggerEntity)
            .findOneByOrFail({ uuid });
        expect(trigger.missionUuid).toBe(otherMissionUuid);
    });

    test('should keep editing triggers that already share a name', async () => {
        const uuid = await createTrigger('nightly');
        const otherUuid = await createTrigger('weekly');
        // written before names had to be unique
        await database
            .getRepository(ActionTriggerEntity)
            .update({ uuid: otherUuid }, { name: 'nightly' });

        // the web app sends every field, also the unchanged ones
        const edited = await send('PATCH', `/${otherUuid}`, {
            name: 'nightly',
            missionUuid,
            description: 'changed',
        });
        expect(edited.status).toBe(200);

        const renamed = await send('PATCH', `/${uuid}`, { name: 'daily' });
        expect(renamed.status).toBe(200);
    });

    test('should not restore a name that was freed and taken while an edit was waiting', async () => {
        const uuid = await createTrigger('nightly');

        const other = database.createQueryRunner();
        await other.startTransaction();
        let edit: Promise<Response>;
        let creation: Promise<Response>;
        try {
            // what a rename holds while it checks the name
            await other.query(
                'SELECT uuid FROM mission WHERE uuid = $1 FOR UPDATE',
                [missionUuid],
            );
            edit = send('PATCH', `/${uuid}`, { description: 'changed' });
            const isWaiting = await Promise.race([
                edit.then(() => false),
                new Promise<boolean>((resolve) =>
                    setTimeout(() => {
                        resolve(true);
                    }, 500),
                ),
            ]);
            expect(isWaiting).toBe(true);
            await other.query(
                'UPDATE action_trigger SET name = $1 WHERE uuid = $2',
                ['weekly', uuid],
            );
            // takes the freed name as soon as the rename is committed
            creation = postTrigger('nightly');
            await other.commitTransaction();
        } finally {
            if (other.isTransactionActive) await other.rollbackTransaction();
            await other.release();
        }

        const responses = await Promise.all([edit, creation]);
        expect(responses.map(({ status }) => status)).toEqual([200, 201]);

        const triggers = await database
            .getRepository(ActionTriggerEntity)
            .find({ where: { missionUuid }, order: { name: 'ASC' } });
        expect(
            triggers.map(({ name, description }) => [name, description]),
        ).toEqual([
            ['nightly', 'desc'],
            ['weekly', 'changed'],
        ]);
    });
});
