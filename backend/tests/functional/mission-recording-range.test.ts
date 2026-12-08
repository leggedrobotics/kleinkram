import {
    FileEntity,
    FileVersionEntity,
    MissionEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import {
    buildFile,
    insertFile,
} from '@kleinkram/backend-common/entities/file/file-version.helpers';
import {
    reserveVersion,
    settleVersion,
} from '@kleinkram/backend-common/entities/file/file-version.transitions';
import { recomputeMissionRecordingRange } from '@kleinkram/backend-common/services/mission-recording-range';
import { FileState, FileType } from '@kleinkram/shared';
import { DEFAULT_URL } from '../auth/utilities';
import { createMissionUsingPost, getAuthHeaders } from '../utils/api-calls';
import { database } from '../utils/database-utilities';
import {
    setupDatabaseHooks,
    setupTestEnvironment,
} from '../utils/test-helpers';

interface Recording {
    filename: string;
    start?: string;
    end?: string;
    state?: FileState;
}

const addFile = async (
    user: UserEntity,
    missionUuid: string,
    { filename, start, end, state = FileState.OK }: Recording,
): Promise<FileEntity> =>
    insertFile(
        database.getRepository(FileEntity).manager,
        buildFile({
            filename,
            mission: { uuid: missionUuid },
            creator: { uuid: user.uuid },
            date: start ? new Date(start) : new Date(),
            recordingStartDate: start ? new Date(start) : null,
            recordingEndDate: end ? new Date(end) : null,
            type: FileType.MCAP,
            size: 1024,
            state,
        }),
    );

const missionWithFiles = async (
    user: UserEntity,
    projectUuid: string,
    name: string,
    recordings: Recording[],
): Promise<string> => {
    const missionUuid = await createMissionUsingPost(
        {
            name,
            projectUUID: projectUuid,
            metadata: {},
            ignoreMissingMetadata: true,
        },
        user,
    );
    for (const recording of recordings) {
        await addFile(user, missionUuid, recording);
    }
    await recomputeMissionRecordingRange(database.manager, [missionUuid]);
    return missionUuid;
};

const rangeOf = async (
    missionUuid: string,
): Promise<[string | undefined, string | undefined]> => {
    const mission = await database
        .getRepository(MissionEntity)
        .findOneByOrFail({ uuid: missionUuid });
    return [
        mission.recordingStartDate?.toISOString(),
        mission.recordingEndDate?.toISOString(),
    ];
};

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

const listMissions = async (
    user: UserEntity,
    query: string,
): Promise<string[]> => {
    const response = await send(user, 'GET', `/missions?take=50&${query}`);
    expect(response.status).toBe(200);
    const json = (await response.json()) as { data: { name: string }[] };
    return json.data.map((mission) => mission.name);
};

const threeMissions = async () => {
    const { user, projectUuid } = await setupTestEnvironment();
    await missionWithFiles(user, projectUuid, 'march', [
        {
            filename: 'a.mcap',
            start: '2024-03-14T08:00:00.000Z',
            end: '2024-03-14T09:00:00.000Z',
        },
    ]);
    await missionWithFiles(user, projectUuid, 'multi_day', [
        { filename: 'a.mcap', start: '2023-07-02T06:00:00.000Z' },
        { filename: 'b.mcap', start: '2023-07-04T15:00:00.000Z' },
    ]);
    await missionWithFiles(user, projectUuid, 'unrecorded', []);
    return { user, query: `projectUuid=${projectUuid}` };
};

describe('Mission Recording Range', () => {
    setupDatabaseHooks();

    test('should span the current versions of the files of the mission', async () => {
        const { user, projectUuid } = await setupTestEnvironment();
        const missionUuid = await missionWithFiles(
            user,
            projectUuid,
            'recorded',
            [
                {
                    filename: 'a.mcap',
                    start: '2024-03-14T08:12:04.000Z',
                    end: '2024-03-14T08:30:46.000Z',
                },
                // no end: its start is its end
                { filename: 'b.mcap', start: '2024-03-14T09:45:19.000Z' },
                { filename: 'params.mcap' },
            ],
        );

        expect(await rangeOf(missionUuid)).toEqual([
            '2024-03-14T08:12:04.000Z',
            '2024-03-14T09:45:19.000Z',
        ]);
    });

    test('if a mission has no file with a recording start, should have no range', async () => {
        const { user, projectUuid } = await setupTestEnvironment();
        const empty = await missionWithFiles(user, projectUuid, 'empty', []);
        const unrecorded = await missionWithFiles(
            user,
            projectUuid,
            'unrecorded',
            [{ filename: 'params.mcap' }],
        );

        expect(await rangeOf(empty)).toEqual([undefined, undefined]);
        expect(await rangeOf(unrecorded)).toEqual([undefined, undefined]);
    });

    test('should leave out canceled uploads', async () => {
        const { user, projectUuid } = await setupTestEnvironment();
        const missionUuid = await missionWithFiles(
            user,
            projectUuid,
            'recorded',
            [
                { filename: 'a.mcap', start: '2024-03-14T08:00:00.000Z' },
                {
                    filename: 'canceled.mcap',
                    start: '2020-01-01T00:00:00.000Z',
                    state: FileState.CANCELED,
                },
            ],
        );

        expect(await rangeOf(missionUuid)).toEqual([
            '2024-03-14T08:00:00.000Z',
            '2024-03-14T08:00:00.000Z',
        ]);
    });

    test('should not change updatedAt of the mission', async () => {
        const { user, missionUuid } = await setupTestEnvironment();
        const missions = database.getRepository(MissionEntity);
        const before = await missions.findOneByOrFail({ uuid: missionUuid });
        await addFile(user, missionUuid, {
            filename: 'a.mcap',
            start: '2024-03-14T08:00:00.000Z',
        });

        await recomputeMissionRecordingRange(database.manager, [missionUuid]);

        const after = await missions.findOneByOrFail({ uuid: missionUuid });
        expect(after.recordingStartDate?.toISOString()).toBe(
            '2024-03-14T08:00:00.000Z',
        );
        expect(after.updatedAt).toEqual(before.updatedAt);
    });

    test('if a file is deleted, should shrink the range', async () => {
        const { user, projectUuid } = await setupTestEnvironment();
        const missionUuid = await missionWithFiles(
            user,
            projectUuid,
            'recorded',
            [
                { filename: 'early.mcap', start: '2024-03-14T08:00:00.000Z' },
                { filename: 'late.mcap', start: '2024-03-15T08:00:00.000Z' },
            ],
        );
        const late = await database
            .getRepository(FileEntity)
            .findOneByOrFail({ filename: 'late.mcap' });

        const response = await send(user, 'DELETE', `/files/${late.uuid}`);
        expect(response.status).toBeLessThan(300);

        expect(await rangeOf(missionUuid)).toEqual([
            '2024-03-14T08:00:00.000Z',
            '2024-03-14T08:00:00.000Z',
        ]);
    });

    test('if files are moved, should update both missions', async () => {
        const { user, projectUuid } = await setupTestEnvironment();
        const source = await missionWithFiles(user, projectUuid, 'source', [
            { filename: 'stays.mcap', start: '2024-03-14T08:00:00.000Z' },
            { filename: 'moves.mcap', start: '2024-03-20T08:00:00.000Z' },
        ]);
        const target = await missionWithFiles(user, projectUuid, 'target', []);
        const moves = await database
            .getRepository(FileEntity)
            .findOneByOrFail({ filename: 'moves.mcap' });

        const response = await send(user, 'PATCH', '/files', {
            fileUUIDs: [moves.uuid],
            missionUUID: target,
        });
        expect(response.status).toBeLessThan(300);

        expect(await rangeOf(source)).toEqual([
            '2024-03-14T08:00:00.000Z',
            '2024-03-14T08:00:00.000Z',
        ]);
        expect(await rangeOf(target)).toEqual([
            '2024-03-20T08:00:00.000Z',
            '2024-03-20T08:00:00.000Z',
        ]);
    });

    test('if the current version changes, should follow the new version', async () => {
        const { user, missionUuid } = await setupTestEnvironment();
        const file = await addFile(user, missionUuid, {
            filename: 'a.mcap',
            start: '2024-03-14T08:00:00.000Z',
        });
        const versions = database.getRepository(FileVersionEntity);
        const second = await reserveVersion(database.manager, file.uuid, {
            type: FileType.MCAP,
            state: FileState.OK,
        });
        await versions.update(
            { uuid: second.uuid },
            { recordingStartDate: new Date('2025-01-01T00:00:00.000Z') },
        );

        expect(await settleVersion(database.manager, second.uuid)).toBe(true);

        expect(await rangeOf(missionUuid)).toEqual([
            '2025-01-01T00:00:00.000Z',
            '2025-01-01T00:00:00.000Z',
        ]);
    });

    describe('GET /missions', () => {
        test('should return the range of each mission', async () => {
            const { user, query } = await threeMissions();
            const response = await send(user, 'GET', `/missions?${query}`);
            const json = (await response.json()) as {
                data: {
                    name: string;
                    recordingStartDate: string | null;
                    recordingEndDate: string | null;
                }[];
            };
            const multiDay = json.data.find((m) => m.name === 'multi_day');
            const unrecorded = json.data.find((m) => m.name === 'unrecorded');
            expect(multiDay?.recordingStartDate).toBe(
                '2023-07-02T06:00:00.000Z',
            );
            expect(multiDay?.recordingEndDate).toBe('2023-07-04T15:00:00.000Z');
            expect(unrecorded?.recordingStartDate).toBeNull();
            expect(unrecorded?.recordingEndDate).toBeNull();
        });

        // `test_mission` of the test environment has no files either, and is
        // older than `unrecorded`
        test.each([
            ['asc', ['multi_day', 'march', 'unrecorded', 'test_mission']],
            ['desc', ['march', 'multi_day', 'unrecorded', 'test_mission']],
        ])(
            'should sort by recordingStartDate %s with unrecorded missions last, newest first',
            async (order, expected) => {
                const { user, query } = await threeMissions();
                expect(
                    await listMissions(
                        user,
                        `${query}&sortBy=recordingStartDate&sortOrder=${order}`,
                    ),
                ).toEqual(expected);
            },
        );

        test('should return missions whose recording overlaps the range', async () => {
            const { user, query } = await threeMissions();
            expect(
                await listMissions(
                    user,
                    `${query}&startDate=2023-07-03T00:00:00.000Z&endDate=2023-07-03T23:59:59.999Z`,
                ),
            ).toEqual(['multi_day']);
        });

        test('if only startDate is given, should return missions recorded until after it', async () => {
            const { user, query } = await threeMissions();
            expect(
                await listMissions(
                    user,
                    `${query}&startDate=2024-03-14T08:30:00.000Z`,
                ),
            ).toEqual(['march']);
        });

        test('if dateField is created, should filter by the creation time', async () => {
            const { user, query } = await threeMissions();
            const names = await listMissions(
                user,
                `${query}&dateField=created&endDate=2000-01-01T00:00:00.000Z`,
            );
            expect(names).toEqual([]);
            const all = await listMissions(
                user,
                `${query}&dateField=created&startDate=2000-01-01T00:00:00.000Z&sortBy=name`,
            );
            expect(all).toEqual([
                'march',
                'multi_day',
                'test_mission',
                'unrecorded',
            ]);
        });

        test('if dateField is uploaded, should reject the request', async () => {
            const { user, query } = await threeMissions();
            const response = await send(
                user,
                'GET',
                `/missions?${query}&dateField=uploaded&startDate=2000-01-01T00:00:00.000Z`,
            );
            expect(response.status).toBe(400);
        });
    });
});
