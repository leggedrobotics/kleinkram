import { UserEntity } from '@kleinkram/backend-common';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../auth/utilities';
import { HeaderCreator } from '../utils/api-calls';
import { setupDatabaseHooks } from '../utils/test-helpers';

/**
 * Maintenance jobs started from the admin settings in the user profile.
 * The paths must match the ones the frontend posts to.
 */
const ADMIN_MAINTENANCE_ENDPOINTS = [
    '/files/resetS3Tags',
    '/files/recomputeFileSizes',
];

const post = async (path: string, user: UserEntity): Promise<Response> =>
    fetch(`${DEFAULT_URL}${path}`, {
        method: 'POST',
        headers: new HeaderCreator(user).getHeaders(),
    });

describe('Admin Maintenance Endpoints', () => {
    setupDatabaseHooks();

    test.each(ADMIN_MAINTENANCE_ENDPOINTS)(
        'should return 403 Forbidden to a user who is not an admin for %s',
        async (path) => {
            const { user } = await generateAndFetchDatabaseUser(
                'internal',
                'user',
            );

            const response = await post(path, user);

            expect(response.status).toBe(403);
        },
    );

    test.each(ADMIN_MAINTENANCE_ENDPOINTS)(
        'should return 201 Created to an admin for %s',
        async (path) => {
            const { user } = await generateAndFetchDatabaseUser(
                'external',
                'admin',
            );

            const response = await post(path, user);

            expect(response.status).toBe(201);
        },
    );
});
