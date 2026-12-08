import {
    FileEntity,
    FileVersionEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import {
    buildFile,
    insertFile,
} from '@kleinkram/backend-common/entities/file/file-version.helpers';
import { FileState, FileType } from '@kleinkram/shared';
import { DEFAULT_URL } from '../auth/utilities';
import { getAuthHeaders } from '../utils/api-calls';
import { database } from '../utils/database-utilities';
import {
    setupDatabaseHooks,
    setupTestEnvironment,
} from '../utils/test-helpers';

interface Recording {
    filename: string;
    start?: string;
    end?: string;
    durationSeconds?: number;
    uploaded: string;
}

/**
 * Files created in the order given, so that `createdAt` (and with it the tie
 * breaker of unrecorded files) follows the list.
 */
const RECORDINGS: Recording[] = [
    {
        filename: 'march.mcap',
        start: '2024-03-14T08:00:00.000Z',
        end: '2024-03-14T08:10:00.000Z',
        uploaded: '2024-11-18T13:05:00.000Z',
    },
    {
        filename: 'multi_day.mcap',
        start: '2023-07-02T06:00:00.000Z',
        end: '2023-07-04T15:00:00.000Z',
        uploaded: '2024-11-18T13:06:00.000Z',
    },
    {
        filename: 'sim.mcap',
        durationSeconds: 120,
        uploaded: '2024-11-19T07:41:00.000Z',
    },
    { filename: 'params.mcap', uploaded: '2024-11-18T13:07:00.000Z' },
];

const setup = async (): Promise<{ user: UserEntity; missionUuid: string }> => {
    const { user, missionUuid } = await setupTestEnvironment();
    const fileRepository = database.getRepository(FileEntity);
    for (const recording of RECORDINGS) {
        const file = await insertFile(
            fileRepository.manager,
            buildFile({
                filename: recording.filename,
                mission: { uuid: missionUuid },
                creator: { uuid: user.uuid },
                date: new Date(recording.start ?? recording.uploaded),
                recordingStartDate: recording.start
                    ? new Date(recording.start)
                    : null,
                recordingEndDate: recording.end
                    ? new Date(recording.end)
                    : null,
                recordingDurationSeconds: recording.durationSeconds ?? null,
                type: FileType.MCAP,
                size: 1024,
                state: FileState.OK,
            }),
        );
        await database
            .getRepository(FileVersionEntity)
            .update(
                { uuid: file.storageUuid },
                { createdAt: new Date(recording.uploaded) },
            );
    }
    return { user, missionUuid };
};

interface ListedFile {
    filename: string;
    durationSeconds: number | null;
    uploadedAt: string;
}

const listFiles = async (
    user: UserEntity,
    missionUuid: string,
    query: string,
): Promise<ListedFile[]> => {
    const response = await fetch(
        `${DEFAULT_URL}/files?take=50&missionUUID=${missionUuid}&${query}`,
        { headers: getAuthHeaders(user) },
    );
    expect(response.status).toBe(200);
    const json = (await response.json()) as { data: ListedFile[] };
    return json.data;
};

const names = async (
    user: UserEntity,
    missionUuid: string,
    query: string,
): Promise<string[]> => {
    const files = await listFiles(user, missionUuid, query);
    return files.map((file) => file.filename);
};

describe('File Recording Sort and Filter', () => {
    setupDatabaseHooks();

    test.each([
        // unrecorded files last in both directions, newest first
        ['recordingStartDate', 'asc', ['multi_day', 'march', 'params', 'sim']],
        ['recordingStartDate', 'desc', ['march', 'multi_day', 'params', 'sim']],
        ['recordingEndDate', 'desc', ['march', 'multi_day', 'params', 'sim']],
        [
            'file.recordingStartDate',
            'asc',
            ['multi_day', 'march', 'params', 'sim'],
        ],
        // what older clients send
        ['date', 'desc', ['march', 'multi_day', 'params', 'sim']],
        ['file.date', 'asc', ['multi_day', 'march', 'params', 'sim']],
        ['durationSeconds', 'asc', ['sim', 'march', 'multi_day', 'params']],
        ['uploadedAt', 'desc', ['sim', 'params', 'multi_day', 'march']],
    ])('should sort by %s %s', async (sortBy, order, expected) => {
        const { user, missionUuid } = await setup();
        expect(
            await names(
                user,
                missionUuid,
                `sortBy=${sortBy}&sortOrder=${order}`,
            ),
        ).toEqual(expected.map((name) => `${name}.mcap`));
    });

    test('should return the length of a recording in simulation time', async () => {
        const { user, missionUuid } = await setup();
        const files = await listFiles(user, missionUuid, 'sortBy=filename');
        const lengths = Object.fromEntries(
            files.map((file) => [file.filename, file.durationSeconds]),
        );
        expect(lengths).toEqual({
            'march.mcap': 600,
            'multi_day.mcap': 205_200,
            'params.mcap': null,
            'sim.mcap': 120,
        });
    });

    test('if no range is given, should not filter by date', async () => {
        const { user, missionUuid } = await setup();
        expect(
            await names(user, missionUuid, 'dateField=recorded'),
        ).toHaveLength(4);
    });

    test('should return files whose recording overlaps the range', async () => {
        const { user, missionUuid } = await setup();
        expect(
            await names(
                user,
                missionUuid,
                'startDate=2023-07-03T00:00:00.000Z&endDate=2023-07-03T23:59:59.999Z',
            ),
        ).toEqual(['multi_day.mcap']);
    });

    test('if only endDate is given, should return files recorded before it', async () => {
        const { user, missionUuid } = await setup();
        expect(
            await names(
                user,
                missionUuid,
                'endDate=2024-01-01T00:00:00.000Z&sortBy=filename',
            ),
        ).toEqual(['multi_day.mcap']);
    });

    test('if dateField is uploaded, should filter by the upload time of the current version', async () => {
        const { user, missionUuid } = await setup();
        expect(
            await names(
                user,
                missionUuid,
                'dateField=uploaded&startDate=2024-11-18T13:06:30.000Z&endDate=2024-11-18T23:59:59.999Z',
            ),
        ).toEqual(['params.mcap']);
    });

    test('should return the upload time of the current version', async () => {
        const { user, missionUuid } = await setup();
        const files = await listFiles(user, missionUuid, 'sortBy=filename');
        expect(files.map((file) => file.uploadedAt)).toEqual([
            '2024-11-18T13:05:00.000Z',
            '2024-11-18T13:06:00.000Z',
            '2024-11-18T13:07:00.000Z',
            '2024-11-19T07:41:00.000Z',
        ]);
    });
});
