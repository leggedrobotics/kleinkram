import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import {
    FileEntity,
    UploadEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import { FileState } from '@kleinkram/shared';
import { createHash } from 'node:crypto';
import { DEFAULT_URL } from '../auth/utilities';
import { getAuthHeaders } from '../utils/api-calls';
import { database } from '../utils/database-utilities';
import {
    setupDatabaseHooks,
    setupTestEnvironment,
} from '../utils/test-helpers';

interface Reservation {
    bucket: string;
    /** id of the upload and the key to upload to */
    fileUUID: string;
    accessCredentials: {
        accessKey: string;
        secretKey: string;
        sessionToken: string;
    };
}

const FILENAME = 'notes.yaml';

const send = (
    user: UserEntity,
    method: string,
    path: string,
    body?: unknown,
): Promise<Response> =>
    fetch(`${DEFAULT_URL}/${path}`, {
        method,
        headers: {
            ...getAuthHeaders(user),
            // eslint-disable-next-line @typescript-eslint/naming-convention
            'Content-Type': 'application/json',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

const reserve = async (
    user: UserEntity,
    missionUuid: string,
): Promise<Reservation> => {
    const response = await send(user, 'POST', 'files/temporaryAccess', {
        filenames: [FILENAME],
        missionUUID: missionUuid,
    });
    expect(response.status).toBe(201);
    const { data } = (await response.json()) as { data: Reservation[] };
    const [reservation] = data;
    if (!reservation) throw new Error('nothing reserved');
    return reservation;
};

const put = async (
    { bucket, accessCredentials }: Reservation,
    key: string,
    content: string,
): Promise<void> => {
    const client = new S3Client({
        endpoint: 'http://localhost:9000',
        forcePathStyle: true,
        region: 'us-east-1',
        credentials: {
            accessKeyId: accessCredentials.accessKey,
            secretAccessKey: accessCredentials.secretKey,
            sessionToken: accessCredentials.sessionToken,
        },
    });
    await client.send(
        new PutObjectCommand({
            Bucket: bucket,
            Key: key,
            Body: Buffer.from(content),
        }),
    );
};

const confirm = async (
    user: UserEntity,
    uuid: string,
    content: string,
): Promise<number> => {
    const response = await send(user, 'POST', 'files/upload/confirm', {
        uuid,
        md5: createHash('md5').update(content).digest('base64'),
    });
    return response.status;
};

const cancel = (
    user: UserEntity,
    missionUuid: string,
    uuid: string,
): Promise<Response> =>
    send(user, 'DELETE', 'files/uploads', { uuids: [uuid], missionUuid });

const getFile = (): Promise<FileEntity> =>
    database.getRepository(FileEntity).findOneByOrFail({ filename: FILENAME });

const served = async (user: UserEntity): Promise<string> => {
    const file = await getFile();
    const response = await send(
        user,
        'GET',
        `files/${file.uuid}/download?expires=true&preview_only=true`,
    );
    expect(response.status).toBe(200);
    const { url } = (await response.json()) as { url: string };
    const object = await fetch(url);
    return object.text();
};

describe('Sealing confirmed uploads', () => {
    setupDatabaseHooks();

    const setup = (): Promise<{ user: UserEntity; missionUuid: string }> =>
        setupTestEnvironment('upload-sealing@kleinkram.dev', 'Upload Sealing');

    test('should not let the uploader change the content after the confirm', async () => {
        const { user, missionUuid } = await setup();
        const upload = await reserve(user, missionUuid);
        await put(upload, upload.fileUUID, 'original: 1');
        expect(await confirm(user, upload.fileUUID, 'original: 1')).toBe(201);
        expect(await served(user)).toBe('original: 1');

        // the credentials are still valid, but reach nothing that is served
        await put(upload, upload.fileUUID, 'replaced: 1');
        expect(await served(user)).toBe('original: 1');
        // also not by confirming again
        expect(await confirm(user, upload.fileUUID, 'replaced: 1')).toBe(201);
        expect(await served(user)).toBe('original: 1');
    });

    test('should not give access to the key the file is served from', async () => {
        const { user, missionUuid } = await setup();
        const upload = await reserve(user, missionUuid);
        const file = await getFile();
        expect(upload.fileUUID).not.toBe(file.uuid);

        for (const key of [
            file.uuid,
            `${upload.fileUUID}-sibling`,
            `${upload.fileUUID}/child`,
        ]) {
            await expect(put(upload, key, 'no: 1')).rejects.toThrow(
                /Access ?Denied|Forbidden/i,
            );
        }
    });

    test('should keep a canceled attempt away from the retry', async () => {
        const { user, missionUuid } = await setup();
        const first = await reserve(user, missionUuid);
        await put(first, first.fileUUID, 'first: 1');
        await cancel(user, missionUuid, first.fileUUID);
        expect((await getFile()).state).toBe(FileState.CANCELED);

        const second = await reserve(user, missionUuid);
        expect(second.fileUUID).not.toBe(first.fileUUID);
        await expect(put(first, second.fileUUID, 'no: 1')).rejects.toThrow(
            /Access ?Denied|Forbidden/i,
        );
        // the first attempt can neither confirm nor cancel the second
        expect(await confirm(user, first.fileUUID, 'first: 1')).toBe(409);
        await cancel(user, missionUuid, first.fileUUID);
        expect((await getFile()).state).toBe(FileState.UPLOADING);

        await put(second, second.fileUUID, 'second: 1');
        expect(await confirm(user, second.fileUUID, 'second: 1')).toBe(201);
        expect(await served(user)).toBe('second: 1');
    });

    test('should not cancel an upload that was confirmed', async () => {
        const { user, missionUuid } = await setup();
        const upload = await reserve(user, missionUuid);
        await put(upload, upload.fileUUID, 'kept: 1');
        expect(await confirm(user, upload.fileUUID, 'kept: 1')).toBe(201);

        await cancel(user, missionUuid, upload.fileUUID);

        expect((await getFile()).state).toBe(FileState.OK);
        expect(await served(user)).toBe('kept: 1');
    });

    test('should end in one state when confirm and cancel overlap', async () => {
        const { user, missionUuid } = await setup();
        const upload = await reserve(user, missionUuid);
        await put(upload, upload.fileUUID, 'race: 1');

        const [status] = await Promise.all([
            confirm(user, upload.fileUUID, 'race: 1'),
            cancel(user, missionUuid, upload.fileUUID),
        ]);

        const { state } = await getFile();
        expect(state).toBe(status === 201 ? FileState.OK : FileState.CANCELED);
    });

    test('should move the object once when confirms overlap', async () => {
        const { user, missionUuid } = await setup();
        const upload = await reserve(user, missionUuid);
        await put(upload, upload.fileUUID, 'twice: 1');

        await Promise.all([
            confirm(user, upload.fileUUID, 'twice: 1'),
            confirm(user, upload.fileUUID, 'twice: 1'),
        ]);

        expect(await served(user)).toBe('twice: 1');
        const row = await database
            .getRepository(UploadEntity)
            .findOneByOrFail({ uuid: upload.fileUUID });
        expect(row.sealedAt).not.toBeNull();
    });

    test('should answer for the file when asked for the id of an upload', async () => {
        const { user, missionUuid } = await setup();
        const upload = await reserve(user, missionUuid);

        const response = await send(
            user,
            'GET',
            `files/exists?uuid=${upload.fileUUID}`,
        );

        expect(response.status).toBe(200);
        expect((await response.json()) as unknown).toMatchObject({
            exists: true,
        });
    });
});
