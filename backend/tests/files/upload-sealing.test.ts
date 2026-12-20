import {
    CopyObjectCommand,
    DeleteObjectCommand,
    PutObjectCommand,
    S3Client,
} from '@aws-sdk/client-s3';
import {
    FileEntity,
    FileEventEntity,
    FileVersionEntity,
    IngestionJobEntity,
    UploadEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import environment from '@kleinkram/backend-common/environment';
import {
    createQueue,
    FileJobs,
    QueueName,
} from '@kleinkram/backend-common/queues/contracts';
import { FileEventType, FileState, QueueState } from '@kleinkram/shared';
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
    return data[0];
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

const waitForIngestion = async (identifier: string): Promise<void> => {
    const queue = database.getRepository(IngestionJobEntity);
    for (let attempt = 0; attempt < 60; attempt++) {
        const { state } = await queue.findOneByOrFail({ identifier });
        if (state >= QueueState.COMPLETED) return;
        await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new Error(`The job of ${identifier} did not finish`);
};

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

const setup = (): Promise<{ user: UserEntity; missionUuid: string }> =>
    setupTestEnvironment('upload-sealing@kleinkram.dev', 'Upload Sealing');

const stateOfFile = async (): Promise<FileState> => {
    const file = await getFile();
    return file.state;
};

describe('Sealing confirmed uploads', () => {
    setupDatabaseHooks();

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
        expect(await stateOfFile()).toBe(FileState.CANCELED);

        const second = await reserve(user, missionUuid);
        expect(second.fileUUID).not.toBe(first.fileUUID);
        await expect(put(first, second.fileUUID, 'no: 1')).rejects.toThrow(
            /Access ?Denied|Forbidden/i,
        );
        // the first attempt can neither confirm nor cancel the second
        expect(await confirm(user, first.fileUUID, 'first: 1')).toBe(409);
        await cancel(user, missionUuid, first.fileUUID);
        expect(await stateOfFile()).toBe(FileState.UPLOADING);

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

        expect(await stateOfFile()).toBe(FileState.OK);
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

        const state = await stateOfFile();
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

    test('should queue the file once if the confirm is sent again', async () => {
        const { user, missionUuid } = await setup();
        const upload = await reserve(user, missionUuid);
        await put(upload, upload.fileUUID, 'again: 1');
        // keeps the first ingestion waiting while the second confirm arrives
        const fileQueue = createQueue<FileJobs>(QueueName.FILES);
        await fileQueue.pause();
        try {
            expect(await confirm(user, upload.fileUUID, 'again: 1')).toBe(201);
            expect(await confirm(user, upload.fileUUID, 'again: 1')).toBe(201);

            const job = await database
                .getRepository(IngestionJobEntity)
                .findOneByOrFail({ displayName: FILENAME });
            const waiting = await fileQueue.getWaiting();
            expect(
                waiting.filter(
                    ({ data }) =>
                        'queueUuid' in data && data.queueUuid === job.uuid,
                ),
            ).toHaveLength(1);
            const completed = await database
                .getRepository(FileEventEntity)
                .countBy({ type: FileEventType.UPLOAD_COMPLETED });
            expect(completed).toBe(1);
        } finally {
            await fileQueue.resume();
            await fileQueue.close();
        }
        const file = await getFile();
        await waitForIngestion(file.uuid);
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

    test('should not accept the bytes of another attempt for one that never arrived', async () => {
        const { user, missionUuid } = await setup();
        const first = await reserve(user, missionUuid);
        await put(first, first.fileUUID, 'first: 1');
        const file = await getFile();

        // the first attempt was moved, but crashed before that was recorded
        const uploads = database.getRepository(UploadEntity);
        await uploads.update(first.fileUUID, { sealStartedAt: new Date() });
        const admin = new S3Client({
            endpoint: 'http://localhost:9000',
            forcePathStyle: true,
            region: 'us-east-1',
            credentials: {
                accessKeyId: environment.S3_ACCESS_KEY,
                secretAccessKey: environment.S3_SECRET_KEY,
            },
        });
        await admin.send(
            new CopyObjectCommand({
                Bucket: first.bucket,
                Key: file.uuid,
                CopySource: `${first.bucket}/${first.fileUUID}`,
            }),
        );
        await admin.send(
            new DeleteObjectCommand({
                Bucket: first.bucket,
                Key: first.fileUUID,
            }),
        );
        await cancel(user, missionUuid, first.fileUUID);

        // the retry uploads nothing, so there is nothing to confirm
        const second = await reserve(user, missionUuid);
        expect(await confirm(user, second.fileUUID, 'first: 1')).toBe(409);
        expect(await confirm(user, second.fileUUID, 'first: 1')).toBe(409);
        expect(await stateOfFile()).toBe(FileState.UPLOADING);

        // and what it does upload replaces the leftover
        await put(second, second.fileUUID, 'second: 1');
        expect(await confirm(user, second.fileUUID, 'second: 1')).toBe(201);
        expect(await served(user)).toBe('second: 1');
    });

    test('should finish a confirm that crashed after moving the object', async () => {
        const { user, missionUuid } = await setup();
        const upload = await reserve(user, missionUuid);
        await put(upload, upload.fileUUID, 'moved: 1');
        expect(await confirm(user, upload.fileUUID, 'moved: 1')).toBe(201);
        const file = await getFile();
        // the job that reads the file writes to it as well
        await waitForIngestion(file.uuid);
        // as if nothing after the move had been recorded
        await database
            .getRepository(UploadEntity)
            .update(upload.fileUUID, { sealedAt: null });
        await database
            .getRepository(FileVersionEntity)
            .update(file.uuid, { state: FileState.UPLOADING });
        await database
            .getRepository(IngestionJobEntity)
            .delete({ identifier: file.uuid });

        expect(await confirm(user, upload.fileUUID, 'moved: 1')).toBe(201);
        expect(await stateOfFile()).toBe(FileState.OK);
        expect(await served(user)).toBe('moved: 1');
    });

    test('should never serve the bytes of an attempt that was canceled', async () => {
        const { user, missionUuid } = await setup();
        const first = await reserve(user, missionUuid);
        await put(first, first.fileUUID, 'first: 1');
        const [firstStatus] = await Promise.all([
            confirm(user, first.fileUUID, 'first: 1'),
            cancel(user, missionUuid, first.fileUUID),
        ]);
        if (firstStatus === 201) {
            expect(await served(user)).toBe('first: 1');
            return;
        }
        const second = await reserve(user, missionUuid);
        await put(second, second.fileUUID, 'second: 1');
        const [secondStatus] = await Promise.all([
            confirm(user, second.fileUUID, 'second: 1'),
            confirm(user, first.fileUUID, 'first: 1'),
        ]);
        expect(secondStatus).toBe(201);
        expect(await served(user)).toBe('second: 1');
    });
});
