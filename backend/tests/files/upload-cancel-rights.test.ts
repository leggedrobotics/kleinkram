import { FileEntity, UserEntity } from '@kleinkram/backend-common';
import { AccessGroupRights, FileState } from '@kleinkram/shared';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../auth/utilities';
import {
    createMissionUsingPost,
    createProjectUsingPost,
    getAuthHeaders,
} from '../utils/api-calls';
import { database } from '../utils/database-utilities';
import { setupDatabaseHooks } from '../utils/test-helpers';

const FILENAME = 'stuck.yaml';

const send = (
    user: UserEntity,
    method: string,
    path: string,
    body: unknown,
): Promise<Response> =>
    fetch(`${DEFAULT_URL}/${path}`, {
        method,
        headers: {
            ...getAuthHeaders(user),
            // eslint-disable-next-line @typescript-eslint/naming-convention
            'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
    });

interface Setup {
    uploader: UserEntity;
    colleague: UserEntity;
    deleter: UserEntity;
    missionUuid: string;
    /** the version left in UPLOADING */
    versionUuid: string;
}

const setup = async (): Promise<Setup> => {
    const { user: owner } = await generateAndFetchDatabaseUser(
        'internal',
        'user',
    );
    const { user: uploader } = await generateAndFetchDatabaseUser(
        'external',
        'user',
    );
    const { user: colleague } = await generateAndFetchDatabaseUser(
        'external',
        'user',
    );
    const { user: deleter } = await generateAndFetchDatabaseUser(
        'external',
        'user',
    );
    const projectUuid = await createProjectUsingPost(
        {
            name: `cancel_rights_${String(Date.now())}`,
            description: 'Upload cancel rights',
            requiredMetadataTypes: [],
            accessGroups: [
                { userUuid: uploader.uuid, rights: AccessGroupRights.CREATE },
                { userUuid: colleague.uuid, rights: AccessGroupRights.WRITE },
                { userUuid: deleter.uuid, rights: AccessGroupRights.DELETE },
            ],
        },
        owner,
    );
    const missionUuid = await createMissionUsingPost(
        {
            name: `cancel_rights_${String(Date.now())}`,
            projectUUID: projectUuid,
            metadata: {},
            ignoreMissingMetadata: true,
        },
        owner,
    );

    const reserved = await send(uploader, 'POST', 'files/temporaryAccess', {
        filenames: [FILENAME],
        missionUUID: missionUuid,
    });
    expect(reserved.status).toBe(201);
    const file = await database
        .getRepository(FileEntity)
        .findOneByOrFail({ filename: FILENAME });
    expect(file.state).toBe(FileState.UPLOADING);

    return {
        uploader,
        colleague,
        deleter,
        missionUuid,
        versionUuid: file.activeVersionUuid ?? file.uuid,
    };
};

const cancel = async (
    user: UserEntity,
    { missionUuid, versionUuid }: Setup,
): Promise<number> => {
    const response = await send(user, 'DELETE', 'files/uploads', {
        uuids: [versionUuid],
        missionUuid,
    });
    return response.status;
};

const stateOfFile = async (): Promise<FileState> => {
    const file = await database
        .getRepository(FileEntity)
        .findOneByOrFail({ filename: FILENAME });
    return file.state;
};

describe('Canceling an upload', () => {
    setupDatabaseHooks();

    test('should let the uploader cancel their own upload with Create rights', async () => {
        const context = await setup();

        expect(await cancel(context.uploader, context)).toBe(200);
        expect(await stateOfFile()).toBe(FileState.CANCELED);
    }, 60_000);

    test('should refuse the upload of another user with only Write rights', async () => {
        const context = await setup();

        expect(await cancel(context.colleague, context)).toBe(403);
        expect(await stateOfFile()).toBe(FileState.UPLOADING);
    }, 60_000);

    test('should let a user with Delete rights cancel the upload of another user', async () => {
        const context = await setup();

        expect(await cancel(context.deleter, context)).toBe(200);
        expect(await stateOfFile()).toBe(FileState.CANCELED);
    }, 60_000);
});
