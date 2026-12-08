import { UserEntity } from '@kleinkram/backend-common';
import { DataType } from '@kleinkram/shared';
import { DEFAULT_URL } from '../auth/utilities';
import {
    createMetadataTypeUsingPost,
    createMissionUsingPost,
    getAuthHeaders,
} from '../utils/api-calls';
import {
    setupDatabaseHooks,
    setupTestEnvironment,
} from '../utils/test-helpers';

const send = (
    user: UserEntity,
    method: string,
    path: string,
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

const setup = async () => {
    const { user, projectUuid } = await setupTestEnvironment();
    const dateType = await createMetadataTypeUsingPost(
        { name: 'Experiment Date', type: DataType.DATE },
        user,
        projectUuid,
    );
    const mission = async (name: string, date?: string): Promise<string> =>
        createMissionUsingPost(
            {
                name,
                projectUUID: projectUuid,
                metadata: date === undefined ? {} : { [dateType]: date },
                ignoreMissingMetadata: true,
            },
            user,
        );
    return { user, projectUuid, dateType, mission };
};

const listNames = async (
    user: UserEntity,
    query: string,
): Promise<string[]> => {
    const response = await send(user, 'GET', `/missions?take=50&${query}`);
    expect(response.status).toBe(200);
    const json = (await response.json()) as { data: { name: string }[] };
    return json.data.map((mission) => mission.name);
};

describe('DATE Metadata', () => {
    setupDatabaseHooks();

    test.each([
        ['2023-02-12', '2023-02-12'],
        // what older clients send: the date as written
        ['2023-02-12T00:00:00.000Z', '2023-02-12'],
        ['2023-02-12T23:30:00-05:00', '2023-02-12'],
        ['2023-02-12 10:30:00+00:00', '2023-02-12'],
    ])('should store %s and return %s', async (sent, returned) => {
        const { user, mission } = await setup();
        const missionUuid = await mission('dated', sent);

        const response = await send(user, 'GET', `/missions/${missionUuid}`);
        const json = (await response.json()) as {
            metadata: { value: unknown }[];
        };
        expect(json.metadata.map((metadata) => metadata.value)).toEqual([
            returned,
        ]);
    });

    test('should filter missions by the date', async () => {
        const { user, projectUuid, mission } = await setup();
        await mission('match', '2023-02-12');
        await mission('other', '2023-02-13');

        expect(
            await listNames(
                user,
                `projectUuid=${projectUuid}&metadata%5BExperiment%20Date%5D=2023-02-12`,
            ),
        ).toEqual(['match']);
    });

    test.each([
        ['asc', ['early', 'late', 'unset', 'test_mission']],
        ['desc', ['late', 'early', 'unset', 'test_mission']],
    ])(
        'should sort by the metadata %s with missions without a value last',
        async (order, expected) => {
            const { user, projectUuid, dateType, mission } = await setup();
            await mission('late', '2024-05-13');
            await mission('early', '2023-02-12');
            await mission('unset');

            expect(
                await listNames(
                    user,
                    `projectUuid=${projectUuid}&sortBy=metadata:${dateType}&sortOrder=${order}`,
                ),
            ).toEqual(expected);
        },
    );

    test('if no project is given, should reject a sort by metadata', async () => {
        const { user, dateType } = await setup();
        const response = await send(
            user,
            'GET',
            `/missions?sortBy=metadata:${dateType}`,
        );
        expect(response.status).toBe(400);
    });
});
