import { IngestionJobEntity } from '@kleinkram/backend-common';
import { UserRole } from '@kleinkram/shared';
import { DEFAULT_URL } from '../auth/utilities';
import { HeaderCreator } from '../utils/api-calls';
import { database } from '../utils/database-utilities';
import {
    setupDatabaseHooks,
    setupTestEnvironment,
} from '../utils/test-helpers';

// The testing stack runs without GOOGLE_DRIVE_IMPORT_ENABLED, so the import
// is off; `drive-import-setting.unit.test.ts` covers the enabled state.
describe('Google Drive Import', () => {
    setupDatabaseHooks();

    test('if the import is disabled, should return 403 Forbidden and queue nothing', async () => {
        const { user, missionUuid } = await setupTestEnvironment(
            'drive-import@leggedrobotics.com',
            'Drive Import User',
            UserRole.ADMIN,
        );
        const headers = new HeaderCreator(user);
        headers.addHeader('Content-Type', 'application/json');

        const response = await fetch(`${DEFAULT_URL}/files/import/drive`, {
            method: 'POST',
            headers: headers.getHeaders(),
            body: JSON.stringify({
                missionUUID: missionUuid,
                driveURL:
                    'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/view',
            }),
        });

        expect(response.status).toBe(403);
        const body = (await response.json()) as { message: string };
        expect(body.message).toContain('GOOGLE_DRIVE_IMPORT_ENABLED');
        expect(await database.getRepository(IngestionJobEntity).count()).toBe(
            0,
        );
    });
});
