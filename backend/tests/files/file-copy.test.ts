import {
    GetObjectCommand,
    GetObjectTaggingCommand,
    HeadObjectCommand,
    PutObjectCommand,
    S3Client,
} from '@aws-sdk/client-s3';
import {
    FileEntity,
    FileEventEntity,
    TopicEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import { FileVersionEntity } from '@kleinkram/backend-common/entities/file/file-version.entity';
import {
    buildFile,
    insertFile,
} from '@kleinkram/backend-common/entities/file/file-version.helpers';
import {
    confirmVersion,
    reserveVersion,
    settleVersion,
} from '@kleinkram/backend-common/entities/file/file-version.transitions';
import environment from '@kleinkram/backend-common/environment';
import {
    createQueue,
    enqueue,
    FileCopyJobName,
    FileCopyJobs,
    QueueName,
    TriggerJobs,
    TypedQueue,
} from '@kleinkram/backend-common/queues/contracts';
import {
    fileCopyJobId,
    fileCopyTriggerJobId,
} from '@kleinkram/backend-common/queues/job-ids';
import { fileCopyJobOptions } from '@kleinkram/backend-common/services/file-copy';
import {
    FileEventType,
    FileState,
    FileType,
    UserRole,
} from '@kleinkram/shared';
import { DEFAULT_URL } from '../auth/utilities';
import {
    createMissionUsingPost,
    createProjectUsingPost,
    getAuthHeaders,
} from '../utils/api-calls';
import { database } from '../utils/database-utilities';
import {
    setupDatabaseHooks,
    setupTestEnvironment,
} from '../utils/test-helpers';

const s3Client = new S3Client({
    endpoint: `http://${environment.S3_ENDPOINT || 'localhost'}:9000`,
    forcePathStyle: true,
    region: 'us-east-1',
    credentials: {
        accessKeyId: environment.S3_ACCESS_KEY,
        secretAccessKey: environment.S3_SECRET_KEY,
    },
});

async function createFile(
    user: UserEntity,
    missionUuid: string,
    filename: string,
): Promise<FileEntity> {
    const fileRepository = database.getRepository(FileEntity);
    return insertFile(
        fileRepository.manager,
        buildFile({
            filename,
            mission: { uuid: missionUuid },
            creator: { uuid: user.uuid },
            date: new Date(),
            type: FileType.BAG,
            size: 1024,
            state: FileState.OK,
        }),
    );
}

async function createFileWithData(
    user: UserEntity,
    missionUuid: string,
    filename: string,
): Promise<FileEntity> {
    const file = await createFile(user, missionUuid, filename);
    await s3Client.send(
        new PutObjectCommand({
            Bucket: environment.S3_DATA_BUCKET_NAME,
            Key: file.uuid,
            Body: Buffer.from('copy me'),
        }),
    );
    return file;
}

async function contentOf(key: string): Promise<string | undefined> {
    const object = await s3Client.send(
        new GetObjectCommand({
            Bucket: environment.S3_DATA_BUCKET_NAME,
            Key: key,
        }),
    );
    return object.Body?.transformToString();
}

/** Makes a new version with this content the current one. */
async function addVersion(
    file: FileEntity,
    content: string,
): Promise<FileVersionEntity> {
    const manager = database.manager;
    const version = await reserveVersion(manager, file.uuid, {
        type: FileType.BAG,
    });
    await s3Client.send(
        new PutObjectCommand({
            Bucket: environment.S3_DATA_BUCKET_NAME,
            Key: version.uuid,
            Body: Buffer.from(content),
        }),
    );
    await confirmVersion(manager, version, { size: content.length });
    expect(await settleVersion(manager, version.uuid)).toBe(true);
    return manager.findOneByOrFail(FileVersionEntity, { uuid: version.uuid });
}

async function objectExists(uuid: string): Promise<boolean> {
    try {
        await s3Client.send(
            new HeadObjectCommand({
                Bucket: environment.S3_DATA_BUCKET_NAME,
                Key: uuid,
            }),
        );
        return true;
    } catch (error: unknown) {
        if ((error as Error).name === 'NotFound') return false;
        throw error;
    }
}

async function sendJson(
    user: UserEntity,
    method: string,
    path: string,
    body: unknown,
): Promise<Response> {
    return fetch(`${DEFAULT_URL}${path}`, {
        method,
        headers: {
            // eslint-disable-next-line @typescript-eslint/naming-convention
            'Content-Type': 'application/json',
            ...getAuthHeaders(user),
        },
        body: JSON.stringify(body),
    });
}

async function copyFiles(
    user: UserEntity,
    fileUUIDs: string[],
    missionUUID: string,
    renames: Record<string, string> = {},
): Promise<Response> {
    return sendJson(user, 'POST', '/files/copy', {
        fileUUIDs,
        missionUUID,
        renames,
    });
}

/** Copies one file and returns the uuid of the copy. */
async function copyFile(
    user: UserEntity,
    fileUuid: string,
    missionUuid: string,
): Promise<string> {
    const response = await copyFiles(user, [fileUuid], missionUuid);
    expect(response.status).toBe(202);
    const { fileUUIDs } = (await response.json()) as { fileUUIDs: string[] };
    expect(fileUUIDs).toHaveLength(1);
    return fileUUIDs[0] ?? '';
}

async function getFile(uuid: string): Promise<FileEntity> {
    return database.getRepository(FileEntity).findOneOrFail({
        where: { uuid },
        relations: {
            mission: { project: true },
            activeVersion: { topics: true },
        },
    });
}

async function stateOf(uuid: string): Promise<FileState> {
    const file = await getFile(uuid);
    return file.state;
}

async function missionOf(uuid: string): Promise<string | undefined> {
    const file = await getFile(uuid);
    return file.mission?.uuid;
}

async function waitUntil(
    what: string,
    condition: () => Promise<boolean>,
): Promise<void> {
    const deadline = Date.now() + 30_000;
    while (!(await condition())) {
        if (Date.now() > deadline) throw new Error(`Timed out: ${what}`);
        await new Promise((resolve) => setTimeout(resolve, 200));
    }
}

/** Waits until the queue consumer finished the copy. */
async function waitForCopy(uuid: string): Promise<FileEntity> {
    await waitUntil(
        `copy ${uuid} is finished`,
        async () => (await stateOf(uuid)) !== FileState.UPLOADING,
    );
    return getFile(uuid);
}

async function createdEvents(uuid: string): Promise<FileEventEntity[]> {
    return database.getRepository(FileEventEntity).find({
        where: { file: { uuid }, type: FileEventType.CREATED },
    });
}

/**
 * `POST /files/copy` answers before the data is copied; the queue consumer
 * copies it. The tests pause the queue to look at (and change) what is in
 * between. They need a running queue consumer.
 */
describe('Copy Files', () => {
    setupDatabaseHooks();

    let user: UserEntity;
    let sourceMissionUuid: string;
    let targetMissionUuid: string;
    let copyQueue: TypedQueue<FileCopyJobs>;
    let triggerQueue: TypedQueue<TriggerJobs>;

    const waitForJob = async (uuid: string): Promise<void> =>
        waitUntil(
            `job of copy ${uuid} is done`,
            async () => !(await copyQueue.getJob(fileCopyJobId(uuid))),
        );

    const triggerJobs = async (uuid: string): Promise<unknown[]> => {
        const jobs = await triggerQueue.getJobs([
            'waiting',
            'active',
            'delayed',
            'completed',
            'failed',
        ]);
        return jobs.filter(
            (job) =>
                job.name === 'fileEvent' &&
                'fileUuid' in job.data &&
                job.data.fileUuid === uuid,
        );
    };

    beforeAll(() => {
        copyQueue = createQueue<FileCopyJobs>(QueueName.FILE_COPIES);
        triggerQueue = createQueue<TriggerJobs>(QueueName.TRIGGERS);
    });

    afterAll(async () => {
        await copyQueue.close();
        await triggerQueue.close();
        s3Client.destroy();
    });

    beforeEach(async () => {
        const environment = await setupTestEnvironment(
            'test-file-copy@leggedrobotics.com',
            'File Copy User',
            UserRole.ADMIN,
        );
        user = environment.user;
        sourceMissionUuid = environment.missionUuid;

        const targetProjectUuid = await createProjectUsingPost(
            {
                name: 'file_copy_target_project',
                description: 'Target of copied files',
                requiredMetadataTypes: [],
            },
            user,
        );
        targetMissionUuid = await createMissionUsingPost(
            {
                name: 'file_copy_target_mission',
                projectUUID: targetProjectUuid,
                metadata: {},
                ignoreMissingMetadata: true,
            },
            user,
        );
    });

    afterEach(async () => {
        await copyQueue.resume();
    });

    test('should return 202 before the data is copied and then finish the copy', async () => {
        const original = await createFileWithData(
            user,
            sourceMissionUuid,
            'copy_me.bag',
        );
        await database.getRepository(TopicEntity).save({
            name: '/imu',
            type: 'sensor_msgs/Imu',
            nrMessages: 10n,
            messageEncoding: 'ros1',
            frequency: 100,
            fileVersionUuid: original.storageUuid,
        });
        await copyQueue.pause();

        const copyUuid = await copyFile(user, original.uuid, targetMissionUuid);

        const accepted = await getFile(copyUuid);
        expect(accepted.state).toBe(FileState.UPLOADING);
        expect(accepted.activeVersion?.copySourceVersionUuid).toBe(
            original.uuid,
        );
        expect(accepted.filename).toBe('copy_me.bag');
        expect(accepted.topics?.map((topic) => topic.name)).toEqual(['/imu']);
        expect(await objectExists(copyUuid)).toBe(false);
        expect(await createdEvents(copyUuid)).toHaveLength(0);

        await copyQueue.resume();
        const copy = await waitForCopy(copyUuid);

        expect(copy.state).toBe(FileState.OK);
        expect(copy.activeVersion?.copySourceVersionUuid).toBeNull();
        expect(copy.mission?.uuid).toBe(targetMissionUuid);
        expect(await missionOf(original.uuid)).toBe(sourceMissionUuid);
        expect(await contentOf(copyUuid)).toBe('copy me');

        const events = await createdEvents(copyUuid);
        expect(events).toHaveLength(1);
        expect(events[0]?.details).toMatchObject({
            copiedFrom: original.uuid,
            fromMission: sourceMissionUuid,
        });

        await waitForJob(copyUuid);
        const { TagSet: tags } = await s3Client.send(
            new GetObjectTaggingCommand({
                Bucket: environment.S3_DATA_BUCKET_NAME,
                Key: copyUuid,
            }),
        );
        expect(tags).toContainEqual({
            Key: 'missionUuid',
            Value: targetMissionUuid,
        });
    }, 60_000);

    test('should log one event and add one trigger if the job runs twice', async () => {
        const original = await createFileWithData(
            user,
            sourceMissionUuid,
            'twice.bag',
        );
        const copyUuid = await copyFile(user, original.uuid, targetMissionUuid);
        await waitForCopy(copyUuid);
        await waitForJob(copyUuid);

        await enqueue(
            copyQueue,
            FileCopyJobName.COPY,
            {
                copyUuid,
                sourceUuid: original.uuid,
                sourceVersionUuid: original.storageUuid,
                sourceMissionUuid,
                actorUuid: user.uuid,
            },
            fileCopyJobOptions(copyUuid),
        );
        await waitForJob(copyUuid);

        expect(await stateOf(copyUuid)).toBe(FileState.OK);
        expect(await objectExists(copyUuid)).toBe(true);
        expect(await createdEvents(copyUuid)).toHaveLength(1);
        expect(await triggerJobs(copyUuid)).toHaveLength(1);
        expect(
            await triggerQueue.getJob(fileCopyTriggerJobId(copyUuid)),
        ).toBeDefined();
    }, 60_000);

    test('should mark the copy as ERROR if the source object is missing', async () => {
        const original = await createFile(
            user,
            sourceMissionUuid,
            'no_data.bag',
        );

        const copyUuid = await copyFile(user, original.uuid, targetMissionUuid);
        const copy = await waitForCopy(copyUuid);

        expect(copy.state).toBe(FileState.ERROR);
        expect(copy.stateComment).toContain('original');
        expect(copy.activeVersion?.copySourceVersionUuid).toBeNull();
        expect(await createdEvents(copyUuid)).toHaveLength(0);
    }, 60_000);

    test('should finish the copy if the source is deleted before it is copied', async () => {
        const original = await createFileWithData(
            user,
            sourceMissionUuid,
            'short_lived.bag',
        );
        await copyQueue.pause();
        const copyUuid = await copyFile(user, original.uuid, targetMissionUuid);

        const response = await sendJson(
            user,
            'DELETE',
            `/files/${original.uuid}`,
            {},
        );
        expect(response.status).toBe(200);
        await copyQueue.resume();

        // the data of a deleted file stays in the storage for a while
        const copy = await waitForCopy(copyUuid);
        expect(copy.state).toBe(FileState.OK);
        expect(await contentOf(copyUuid)).toBe('copy me');
    }, 60_000);

    test('should finish the copy if the source is moved and renamed before it is copied', async () => {
        const original = await createFileWithData(
            user,
            sourceMissionUuid,
            'moved.bag',
        );
        await copyQueue.pause();
        const copyUuid = await copyFile(user, original.uuid, targetMissionUuid);

        const response = await sendJson(user, 'PATCH', '/files', {
            fileUUIDs: [original.uuid],
            missionUUID: targetMissionUuid,
            renames: { [original.uuid]: 'moved_and_renamed.bag' },
        });
        expect(response.status).toBe(200);
        await copyQueue.resume();

        const copy = await waitForCopy(copyUuid);
        expect(copy.state).toBe(FileState.OK);
        expect(await contentOf(copyUuid)).toBe('copy me');
        expect(await missionOf(original.uuid)).toBe(targetMissionUuid);
    }, 60_000);

    test('should not cancel a copy whose job was lost', async () => {
        const original = await createFileWithData(
            user,
            sourceMissionUuid,
            'lost_job.bag',
        );
        await copyQueue.pause();
        const copyUuid = await copyFile(user, original.uuid, targetMissionUuid);
        const job = await copyQueue.getJob(fileCopyJobId(copyUuid));
        await job?.remove();

        const response = await sendJson(user, 'DELETE', '/files/uploads', {
            uuids: [copyUuid],
            missionUuid: targetMissionUuid,
        });

        expect(response.status).toBe(200);
        expect(await stateOf(copyUuid)).toBe(FileState.UPLOADING);
    }, 60_000);

    test('should copy the version that was current when the copy was accepted', async () => {
        const original = await createFileWithData(
            user,
            sourceMissionUuid,
            'versions.bag',
        );
        const second = await addVersion(original, 'second version');
        await copyQueue.pause();
        const copyUuid = await copyFile(user, original.uuid, targetMissionUuid);
        await addVersion(original, 'third version');
        await copyQueue.resume();

        const copy = await waitForCopy(copyUuid);

        expect(copy.state).toBe(FileState.OK);
        expect(copy.size).toBe(second.size);
        expect(copy.storageUuid).toBe(copyUuid);
        expect(await contentOf(copyUuid)).toBe('second version');
        const versions = await database
            .getRepository(FileVersionEntity)
            .findBy({ fileUuid: copyUuid });
        expect(versions).toHaveLength(1);
    }, 60_000);

    test('should keep the data of a finished copy that is deleted if its job runs again', async () => {
        const original = await createFileWithData(
            user,
            sourceMissionUuid,
            'grace.bag',
        );
        const copyUuid = await copyFile(user, original.uuid, targetMissionUuid);
        await waitForCopy(copyUuid);
        await waitForJob(copyUuid);
        const response = await sendJson(
            user,
            'DELETE',
            `/files/${copyUuid}`,
            {},
        );
        expect(response.status).toBe(200);

        await enqueue(
            copyQueue,
            FileCopyJobName.COPY,
            {
                copyUuid,
                sourceUuid: original.uuid,
                sourceVersionUuid: original.storageUuid,
                actorUuid: user.uuid,
            },
            fileCopyJobOptions(copyUuid),
        );
        await waitForJob(copyUuid);

        expect(await objectExists(copyUuid)).toBe(true);
    }, 60_000);

    test.each(['one file', 'many files'])(
        'should leave no object if the copy is deleted before it is made (%s)',
        async (route) => {
            const original = await createFileWithData(
                user,
                sourceMissionUuid,
                'deleted.bag',
            );
            await copyQueue.pause();
            const copyUuid = await copyFile(
                user,
                original.uuid,
                targetMissionUuid,
            );

            const response =
                route === 'one file'
                    ? await sendJson(user, 'DELETE', `/files/${copyUuid}`, {})
                    : await sendJson(user, 'DELETE', '/files', {
                          uuids: [copyUuid],
                          missionUUID: targetMissionUuid,
                      });
            expect(response.status).toBe(200);
            await copyQueue.resume();
            await waitForJob(copyUuid);

            expect(await objectExists(copyUuid)).toBe(false);
            expect(await objectExists(original.uuid)).toBe(true);
            const row = await database.getRepository(FileEntity).findOne({
                where: { uuid: copyUuid },
                withDeleted: true,
            });
            expect(row?.state).toBe(FileState.UPLOADING);
            expect(await triggerJobs(copyUuid)).toHaveLength(0);
        },
        60_000,
    );

    test('should not cancel a copy through the upload endpoint', async () => {
        const original = await createFileWithData(
            user,
            sourceMissionUuid,
            'not_an_upload.bag',
        );
        await copyQueue.pause();
        const copyUuid = await copyFile(user, original.uuid, targetMissionUuid);

        // so that the UI offers to delete it instead
        const detail = await fetch(`${DEFAULT_URL}/files/${copyUuid}`, {
            headers: getAuthHeaders(user),
        });
        const { pendingVersion } = (await detail.json()) as {
            pendingVersion: { copying: boolean } | null;
        };
        expect(pendingVersion?.copying).toBe(true);

        const response = await sendJson(user, 'DELETE', '/files/uploads', {
            uuids: [copyUuid],
            missionUuid: targetMissionUuid,
        });
        expect(response.status).toBe(200);
        expect(await stateOf(copyUuid)).toBe(FileState.UPLOADING);
        await copyQueue.resume();

        const copy = await waitForCopy(copyUuid);
        expect(copy.state).toBe(FileState.OK);
    }, 60_000);

    test('should return the ids of several copies in the order of the request', async () => {
        const originals: FileEntity[] = [];
        for (const name of ['c.bag', 'a.bag', 'b.bag']) {
            originals.push(
                await createFileWithData(user, sourceMissionUuid, name),
            );
        }

        const response = await copyFiles(
            user,
            originals.map((file) => file.uuid),
            targetMissionUuid,
        );

        expect(response.status).toBe(202);
        const { fileUUIDs } = (await response.json()) as {
            fileUUIDs: string[];
        };
        const copies: FileEntity[] = [];
        for (const uuid of fileUUIDs) copies.push(await waitForCopy(uuid));
        expect(copies.map((copy) => copy.filename)).toEqual([
            'c.bag',
            'a.bag',
            'b.bag',
        ]);
        expect(copies.map((copy) => copy.state)).toEqual([
            FileState.OK,
            FileState.OK,
            FileState.OK,
        ]);
    }, 60_000);

    test('should copy and rename a file named by an uppercase uuid', async () => {
        const original = await createFileWithData(
            user,
            sourceMissionUuid,
            'copy.bag',
        );

        const response = await copyFiles(
            user,
            [original.uuid.toUpperCase()],
            targetMissionUuid.toUpperCase(),
            { [original.uuid.toUpperCase()]: 'renamed_copy.bag' },
        );

        expect(response.status).toBe(202);
        const { fileUUIDs } = (await response.json()) as {
            fileUUIDs: string[];
        };
        expect(fileUUIDs).toHaveLength(1);
        const copy = await waitForCopy(fileUUIDs[0] ?? '');
        expect(copy.mission?.uuid).toBe(targetMissionUuid);
        expect(copy.filename).toBe('renamed_copy.bag');
        expect(copy.state).toBe(FileState.OK);
    }, 60_000);

    test('should return 409 when copying into the same mission without a rename', async () => {
        const original = await createFile(user, sourceMissionUuid, 'twin.bag');

        const response = await copyFiles(
            user,
            [original.uuid],
            sourceMissionUuid,
        );

        expect(response.status).toBe(409);
    }, 30_000);

    test('should return 409 when copying a file that is not OK', async () => {
        const original = await createFile(
            user,
            sourceMissionUuid,
            'unfinished.bag',
        );
        await database
            .getRepository(FileVersionEntity)
            .update(original.storageUuid, { state: FileState.UPLOADING });

        const response = await copyFiles(
            user,
            [original.uuid],
            targetMissionUuid,
        );

        expect(response.status).toBe(409);
    }, 30_000);
});
