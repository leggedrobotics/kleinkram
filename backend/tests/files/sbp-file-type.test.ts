import { FileEntity } from '@kleinkram/backend-common';
import { UserEntity } from '@kleinkram/backend-common/entities/user/user.entity';
import { FileType } from '@kleinkram/shared';
import { DEFAULT_URL } from '../auth/utilities';
import { getAuthHeaders } from '../utils/api-calls';
import { database } from '../utils/database-utilities';
import {
    setupDatabaseHooks,
    setupTestEnvironment,
} from '../utils/test-helpers';

const FILENAME = 'swiftnav-20261214-101500.sbp';

const send = async (
    user: UserEntity,
    method: string,
    path: string,
    body?: unknown,
): Promise<{ status: number; json: unknown }> => {
    const response = await fetch(`${DEFAULT_URL}${path}`, {
        method,
        headers: {
            // eslint-disable-next-line @typescript-eslint/naming-convention
            'Content-Type': 'application/json',
            ...getAuthHeaders(user),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    return {
        status: response.status,
        json: text === '' ? undefined : (JSON.parse(text) as unknown),
    };
};

/**
 * Reserves an upload, which creates the file without sending any data, and
 * returns the file.
 */
const reserveUpload = async (
    user: UserEntity,
    missionUuid: string,
): Promise<FileEntity> => {
    const response = await send(user, 'POST', '/files/temporaryAccess', {
        filenames: [FILENAME],
        missionUUID: missionUuid,
    });
    expect(response.status).toBeLessThan(300);
    return database.getRepository(FileEntity).findOneOrFail({
        where: { filename: FILENAME },
        relations: { activeVersion: true },
    });
};

describe('SBP File Type', () => {
    setupDatabaseHooks();

    test('should create a file of type SBP for an .sbp upload', async () => {
        const { user, missionUuid } = await setupTestEnvironment();
        const file = await reserveUpload(user, missionUuid);

        expect(file.activeVersion?.type).toBe(FileType.SBP);
    });

    test('if an SBP file is renamed to .log, should refuse it', async () => {
        const { user, missionUuid } = await setupTestEnvironment();
        const file = await reserveUpload(user, missionUuid);

        const response = await send(user, 'PUT', `/files/${file.uuid}`, {
            uuid: file.uuid,
            filename: 'swiftnav-20261214-101500.log',
        });

        expect(response.status).toBe(400);
        expect((response.json as { message: string }).message).toBe(
            'File ending must be one of: .sbp',
        );
    });
});
