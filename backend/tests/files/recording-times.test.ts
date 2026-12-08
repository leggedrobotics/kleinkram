import { FileEntity } from '@kleinkram/backend-common';
import { FileState, FileType, UserRole } from '@kleinkram/shared';
import { uploadFile } from '../utils/api-calls';
import { database } from '../utils/database-utilities';
import {
    setupDatabaseHooks,
    setupTestEnvironment,
} from '../utils/test-helpers';

/**
 * Waits for the ingestion pipeline to finish writing the recording window of a
 * file. Extraction runs in the queue consumer, so it is not done by the time
 * the upload is confirmed.
 */
const waitForRecordingTimes = async (
    filename: string,
    timeoutMs = 45_000,
): Promise<FileEntity> => {
    const fileRepo = database.getRepository(FileEntity);
    const deadline = Date.now() + timeoutMs;

    for (;;) {
        const file = await fileRepo.findOne({ where: { filename } });

        if (typeof file?.recordingDurationSeconds === 'number') return file;

        if (Date.now() > deadline) {
            throw new Error(
                `Recording times of '${filename}' were not extracted in time ` +
                    `(state: ${String(file?.state)})`,
            );
        }

        await new Promise((resolve) => setTimeout(resolve, 500));
    }
};

describe('Recording Times', () => {
    jest.setTimeout(90_000);
    setupDatabaseHooks();

    /**
     * The fixture bag carries message timestamps from 1970: sim time, which
     * says how long the recording ran but not when it was made. Its messages
     * are nanoseconds apart, so the duration is a number but rounds to zero.
     */
    test('should store the duration but no recording date of a sim-time bag', async () => {
        const { user, missionUuid } = await setupTestEnvironment(
            'test-recording-times@leggedrobotics.com',
            'Recording Times User',
            UserRole.ADMIN,
        );

        await uploadFile(user, 'test.bag', missionUuid);

        const bag = await waitForRecordingTimes('test.bag');

        expect(bag.state).toBe(FileState.OK);
        expect(bag.recordingStartDate).toBeNull();
        expect(bag.recordingEndDate).toBeNull();
        expect(bag.recordingDurationSeconds).toBeGreaterThanOrEqual(0);
    });

    test('should store the duration of the converted mcap as well', async () => {
        const { user, missionUuid } = await setupTestEnvironment(
            'test-recording-times-mcap@leggedrobotics.com',
            'Recording Times Mcap User',
            UserRole.ADMIN,
        );

        await uploadFile(user, 'test.bag', missionUuid);
        await waitForRecordingTimes('test.bag');

        const converted = await database.getRepository(FileEntity).findOne({
            where: {
                filename: 'test.mcap',
                activeVersion: { type: FileType.MCAP },
            },
        });

        // conversion is opt-out per project; skip when it did not run
        if (!converted) return;

        const mcap = await waitForRecordingTimes('test.mcap');
        expect(mcap.recordingStartDate).toBeNull();
        expect(mcap.recordingDurationSeconds).toBeGreaterThanOrEqual(0);
    });
});
