import { FileEntity } from '@kleinkram/backend-common';
import {
    buildFile,
    insertFile,
} from '@kleinkram/backend-common/entities/file/file-version.helpers';
import { FileState, FileType } from '@kleinkram/shared';
import { DEFAULT_URL } from '../auth/utilities';
import { HeaderCreator } from '../utils/api-calls';
import { database } from '../utils/database-utilities';
import {
    setupDatabaseHooks,
    setupTestEnvironment,
} from '../utils/test-helpers';

const RECORDED = new Date('2024-03-14T08:12:04.000Z');

describe('File Update', () => {
    setupDatabaseHooks();

    test.each([
        ['a date', { date: '1999-01-01T00:00:00.000Z' }],
        ['no date', {}],
    ])(
        'if the body holds %s, should keep the recording time',
        async (_, date) => {
            const { user, missionUuid } = await setupTestEnvironment();
            const fileRepository = database.getRepository(FileEntity);
            const file = await insertFile(
                fileRepository.manager,
                buildFile({
                    filename: 'lidar.mcap',
                    mission: { uuid: missionUuid },
                    creator: { uuid: user.uuid },
                    date: RECORDED,
                    recordingStartDate: RECORDED,
                    type: FileType.MCAP,
                    size: 1024,
                    state: FileState.OK,
                }),
            );

            const headers = new HeaderCreator(user);
            headers.addHeader('Content-Type', 'application/json');
            const response = await fetch(`${DEFAULT_URL}/files/${file.uuid}`, {
                method: 'PUT',
                headers: headers.getHeaders(),
                body: JSON.stringify({
                    uuid: file.uuid,
                    filename: 'renamed.mcap',
                    ...date,
                }),
            });

            expect(response.status).toBe(200);
            const updated = await fileRepository.findOneByOrFail({
                uuid: file.uuid,
            });
            expect(updated.filename).toBe('renamed.mcap');
            expect(updated.date).toEqual(RECORDED);
            expect(updated.recordingStartDate).toEqual(RECORDED);
        },
    );
});
