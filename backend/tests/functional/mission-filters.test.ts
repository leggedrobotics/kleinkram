import {
    FileEntity,
    MissionEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import {
    buildFile,
    insertFile,
} from '@kleinkram/backend-common/entities/file/file-version.helpers';
import {
    AccessGroupRights,
    DataType,
    FileType,
    UserRole,
} from '@kleinkram/shared';
import { DEFAULT_URL } from '../auth/utilities';
import {
    createMissionUsingPost,
    createProjectUsingPost,
    getAuthHeaders,
    getProjectMetadataTypeUuid,
} from '../utils/api-calls';
import {
    database,
    getUserFromDatabase,
    mockDatabaseUser,
} from '../utils/database-utilities';
import { setupDatabaseHooks } from '../utils/test-helpers';

interface Fixture {
    user: UserEntity;
    /** may read the project, but is no admin */
    member: UserEntity;
    projectUuid: string;
    types: Record<'robot' | 'speed' | 'day' | 'outdoor' | 'operator', string>;
}

/**
 * alpha: two files of 100 bytes, every metadata type set, recorded in May 2024
 * beta: one file of 1000 bytes, every metadata type set
 * gamma: no files, no metadata
 */
const setup = async (): Promise<Fixture> => {
    const user = await getUserFromDatabase(
        await mockDatabaseUser(
            'mission-filters@kleinkram.dev',
            'Filter User',
            UserRole.ADMIN,
        ),
    );
    const member = await getUserFromDatabase(
        await mockDatabaseUser(
            'mission-filters-member@kleinkram.dev',
            'Filter Member',
            UserRole.USER,
        ),
    );
    const projectUuid = await createProjectUsingPost(
        {
            name: 'mission_filters_project',
            description: 'missions to filter',
            accessGroups: [
                { userUuid: member.uuid, rights: AccessGroupRights.READ },
            ],
            metadataTypes: [
                { type: DataType.STRING, name: 'robot', required: false },
                { type: DataType.NUMBER, name: 'speed', required: false },
                { type: DataType.DATE, name: 'day', required: false },
                { type: DataType.BOOLEAN, name: 'outdoor', required: false },
                { type: DataType.STRING, name: 'operator', required: true },
            ],
        },
        user,
    );
    const types = Object.fromEntries(
        await Promise.all(
            ['robot', 'speed', 'day', 'outdoor', 'operator'].map(
                async (name) => [
                    name,
                    await getProjectMetadataTypeUuid(projectUuid, name, user),
                ],
            ),
        ),
    ) as Fixture['types'];

    const mission = (name: string, metadata: Record<string, string>) =>
        createMissionUsingPost(
            {
                name,
                projectUUID: projectUuid,
                metadata,
                ignoreMissingMetadata: true,
            },
            user,
        );
    const alpha = await mission('alpha', {
        [types.robot]: 'ANYmal',
        [types.speed]: '1.5',
        [types.day]: '2024-05-13',
        [types.outdoor]: 'true',
        [types.operator]: 'Ada',
    });
    const beta = await mission('beta', {
        [types.robot]: 'Spot_1',
        [types.speed]: '3',
        [types.day]: '2024-06-01',
        [types.outdoor]: 'false',
        [types.operator]: 'Bob',
    });
    await mission('gamma', {});

    const fileRepository = database.getRepository(FileEntity);
    for (const [missionUuid, filename, size] of [
        [alpha, 'a_1.bag', 100],
        [alpha, 'a_2.bag', 100],
        [beta, 'b.bag', 1000],
    ] as const) {
        await insertFile(
            fileRepository.manager,
            buildFile({
                filename,
                mission: { uuid: missionUuid },
                creator: { uuid: user.uuid },
                date: new Date(),
                type: FileType.BAG,
                size,
            }),
        );
    }
    await database.getRepository(MissionEntity).update(alpha, {
        recordingStartDate: new Date('2024-05-13T10:00:00Z'),
        recordingEndDate: new Date('2024-05-13T12:00:00Z'),
    });

    return { user, member, projectUuid, types };
};

const request = (
    { user, projectUuid }: Fixture,
    filters: unknown,
    query = 'take=50&sortBy=name&sortDirection=ASC',
): Promise<Response> =>
    fetch(
        `${DEFAULT_URL}/missions?${query}&projectUuid=${projectUuid}&filters=${encodeURIComponent(JSON.stringify(filters))}`,
        { headers: getAuthHeaders(user) },
    );

const filteredNames = async (
    fixture: Fixture,
    filters: unknown,
): Promise<string[]> => {
    const response = await request(fixture, filters);
    expect(response.status).toBe(200);
    const json = (await response.json()) as { data: { name: string }[] };
    return json.data.map((mission) => mission.name);
};

describe('Mission column filters', () => {
    setupDatabaseHooks();

    test('should filter by a part of the name, ignoring case', async () => {
        const fixture = await setup();
        expect(
            await filteredNames(fixture, { name: { contains: 'ALP' } }),
        ).toEqual(['alpha']);
    });

    test('should filter by a part of the creator name', async () => {
        const fixture = await setup();
        expect(
            await filteredNames(fixture, { creator: { contains: 'filter' } }),
        ).toEqual(['alpha', 'beta', 'gamma']);
        expect(
            await filteredNames(fixture, { creator: { contains: 'nobody' } }),
        ).toEqual([]);
    });

    test('should filter by the number of files and the size', async () => {
        const fixture = await setup();
        expect(
            await filteredNames(fixture, { filesCount: { min: 1, max: 1 } }),
        ).toEqual(['beta']);
        expect(await filteredNames(fixture, { size: { min: 150 } })).toEqual([
            'alpha',
            'beta',
        ]);
    });

    test('should filter by the number of missing required metadata types', async () => {
        const fixture = await setup();
        expect(
            await filteredNames(fixture, { missingMetadata: { max: 0 } }),
        ).toEqual(['alpha', 'beta']);
        expect(
            await filteredNames(fixture, { missingMetadata: { min: 1 } }),
        ).toEqual(['gamma']);
    });

    test('should filter by recordings that overlap the range', async () => {
        const fixture = await setup();
        expect(
            await filteredNames(fixture, {
                recordingStartDate: {
                    from: '2024-05-13T11:00:00Z',
                    to: '2024-05-14T00:00:00Z',
                },
            }),
        ).toEqual(['alpha']);
        expect(
            await filteredNames(fixture, {
                recordingStartDate: { from: '2024-05-13T12:00:01Z' },
            }),
        ).toEqual([]);
        expect(
            await filteredNames(fixture, {
                recordingStartDate: { isSet: false },
            }),
        ).toEqual(['beta', 'gamma']);
    });

    test('should read a time with spaces around it', async () => {
        const fixture = await setup();
        expect(
            await filteredNames(fixture, {
                createdAt: { from: ' 2000-01-01T00:00:00Z ' },
            }),
        ).toEqual(['alpha', 'beta', 'gamma']);
    });

    test('should filter by the creation time', async () => {
        const fixture = await setup();
        expect(
            await filteredNames(fixture, {
                createdAt: { from: '2000-01-01T00:00:00Z' },
            }),
        ).toEqual(['alpha', 'beta', 'gamma']);
        expect(
            await filteredNames(fixture, {
                createdAt: { to: '2000-01-01T00:00:00Z' },
            }),
        ).toEqual([]);
    });

    test('should filter by a part of a text metadata value, with % and _ matching themselves', async () => {
        const fixture = await setup();
        const robot = `metadata:${fixture.types.robot}`;
        expect(
            await filteredNames(fixture, { [robot]: { contains: 'any' } }),
        ).toEqual(['alpha']);
        expect(
            await filteredNames(fixture, { [robot]: { contains: 't_1' } }),
        ).toEqual(['beta']);
        expect(
            await filteredNames(fixture, { [robot]: { contains: 'o_' } }),
        ).toEqual([]);
        expect(
            await filteredNames(fixture, { [robot]: { contains: '%' } }),
        ).toEqual([]);
    });

    test('should filter by a range of a number metadata value', async () => {
        const fixture = await setup();
        expect(
            await filteredNames(fixture, {
                [`metadata:${fixture.types.speed}`]: { min: 2 },
            }),
        ).toEqual(['beta']);
        expect(
            await filteredNames(fixture, {
                [`metadata:${fixture.types.speed}`]: { max: 1.5 },
            }),
        ).toEqual(['alpha']);
    });

    test('should filter by a range of a date metadata value, both days included', async () => {
        const fixture = await setup();
        expect(
            await filteredNames(fixture, {
                [`metadata:${fixture.types.day}`]: {
                    from: '2024-05-13',
                    to: '2024-05-13',
                },
            }),
        ).toEqual(['alpha']);
    });

    test('should filter by a boolean metadata value', async () => {
        const fixture = await setup();
        expect(
            await filteredNames(fixture, {
                [`metadata:${fixture.types.outdoor}`]: { equals: false },
            }),
        ).toEqual(['beta']);
    });

    test('should filter by whether a metadata value is set', async () => {
        const fixture = await setup();
        const robot = `metadata:${fixture.types.robot}`;
        expect(
            await filteredNames(fixture, { [robot]: { isSet: false } }),
        ).toEqual(['gamma']);
        expect(
            await filteredNames(fixture, { [robot]: { isSet: true } }),
        ).toEqual(['alpha', 'beta']);
    });

    test('should return the missions that match every filter', async () => {
        const fixture = await setup();
        expect(
            await filteredNames(fixture, {
                filesCount: { min: 1 },
                [`metadata:${fixture.types.outdoor}`]: { equals: true },
            }),
        ).toEqual(['alpha']);
    });

    test('should count every matching mission, not only the page', async () => {
        const fixture = await setup();
        const response = await request(
            fixture,
            { filesCount: { min: 1 } },
            'take=1&sortBy=name&sortDirection=ASC',
        );
        expect(response.status).toBe(200);
        const json = (await response.json()) as {
            count: number;
            data: { name: string }[];
        };
        expect(json.data.map((mission) => mission.name)).toEqual(['alpha']);
        expect(json.count).toBe(2);
    });

    test('should combine a metadata filter with a sort by metadata', async () => {
        const fixture = await setup();
        const response = await request(
            fixture,
            { [`metadata:${fixture.types.robot}`]: { isSet: true } },
            `take=50&sortBy=metadata:${fixture.types.speed}&sortOrder=desc`,
        );
        expect(response.status).toBe(200);
        const json = (await response.json()) as { data: { name: string }[] };
        expect(json.data.map((mission) => mission.name)).toEqual([
            'beta',
            'alpha',
        ]);
    });

    test.each([
        ['an unknown column', { color: { contains: 'red' } }],
        [
            'a condition the column does not take',
            { filesCount: { contains: '1' } },
        ],
        ['isSet on a column that is never empty', { name: { isSet: true } }],
        ['a number that is none', { size: { min: 'big' } }],
        ['a time that is none', { createdAt: { from: 'yesterday' } }],
        ['a time that is no ISO 8601', { createdAt: { from: '05/13/2024' } }],
        [
            'a time on a day that does not exist',
            { createdAt: { from: '2024-02-30T00:00:00Z' } },
        ],
        [
            'a recording bound on a day that does not exist',
            { recordingStartDate: { to: '2024-02-31' } },
        ],
        ['an empty text', { name: { contains: '' } }],
        ['a condition that is no object', { name: 'alpha' }],
        [
            'a metadata key that is no uuid',
            { 'metadata:robot': { isSet: true } },
        ],
    ])('if the filters hold %s, should answer 400', async (_, filters) => {
        const fixture = await setup();
        const response = await request(fixture, filters);
        expect(response.status).toBe(400);
    });

    test('if the date of a date metadata filter is none, should answer 400', async () => {
        const fixture = await setup();
        const response = await request(fixture, {
            [`metadata:${fixture.types.day}`]: { from: 'May' },
        });
        expect(response.status).toBe(400);
    });

    test('if no project is given, should reject a metadata filter', async () => {
        const fixture = await setup();
        const response = await fetch(
            `${DEFAULT_URL}/missions?filters=${encodeURIComponent(
                JSON.stringify({
                    [`metadata:${fixture.types.robot}`]: { isSet: true },
                }),
            )}`,
            { headers: getAuthHeaders(fixture.user) },
        );
        expect(response.status).toBe(400);
    });

    test('if the metadata type belongs to another project, should answer 400', async () => {
        const fixture = await setup();
        const otherProject = await createProjectUsingPost(
            { name: 'other_project', description: 'other' },
            fixture.user,
        );
        const response = await request(
            { ...fixture, projectUuid: otherProject },
            { [`metadata:${fixture.types.robot}`]: { isSet: true } },
        );
        expect(response.status).toBe(400);
    });

    test('if the caller can read the project but is no admin, should filter by its metadata', async () => {
        const fixture = await setup();
        expect(
            await filteredNames(
                { ...fixture, user: fixture.member },
                { [`metadata:${fixture.types.robot}`]: { contains: 'spot' } },
            ),
        ).toEqual(['beta']);
    });

    test('if the caller cannot see the project, should answer a metadata filter like one of an unknown type', async () => {
        const fixture = await setup();
        const outsider = await getUserFromDatabase(
            await mockDatabaseUser(
                'mission-filters-outsider@kleinkram.dev',
                'Filter Outsider',
                UserRole.USER,
            ),
        );
        const response = await request(
            { ...fixture, user: outsider },
            { [`metadata:${fixture.types.robot}`]: { isSet: true } },
        );
        expect(response.status).toBe(400);
    });
});
