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
    IngestionJobEntity,
    TopicEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import { redis } from '@kleinkram/backend-common/consts';
import environment from '@kleinkram/backend-common/environment';
import {
    FILE_COPY_QUEUE,
    FileCopyJob,
    fileCopyJobId,
    fileCopyJobOptions,
    fileCopyTriggerJobId,
} from '@kleinkram/backend-common/services/file-copy';
import {
    FileEventType,
    FileLocation,
    FileState,
    FileType,
    QueueState,
    UserRole,
} from '@kleinkram/shared';
import Queue from 'bull';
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
    return fileRepository.save(
        fileRepository.create({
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

async function deleteMany(
    user: UserEntity,
    missionUUID: string,
    uuids: string[],
): Promise<Response> {
    return sendJson(user, 'DELETE', '/files', { uuids, missionUUID });
}

async function deleteOne(user: UserEntity, uuid: string): Promise<Response> {
    return sendJson(user, 'DELETE', `/files/${uuid}`, {});
}

async function expectDeleteStatus(
    user: UserEntity,
    uuid: string,
    status: number,
): Promise<void> {
    const response = await deleteOne(user, uuid);
    expect(response.status).toBe(status);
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
        relations: { mission: { project: true }, topics: true },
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

/** Waits until a request waits for a row lock. */
async function waitForLock(): Promise<void> {
    await waitUntil('a request waits for a lock', async () => {
        const rows = await database.query<{ waiting: number }[]>(
            `SELECT count(*)::int AS waiting FROM pg_stat_activity
             WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        );
        return rows.some((row) => row.waiting > 0);
    });
}

async function deletedEvents(uuid: string): Promise<number> {
    return database.getRepository(FileEventEntity).count({
        where: { file: { uuid }, type: FileEventType.DELETED },
        withDeleted: true,
    });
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
    let copyQueue: Queue.Queue<FileCopyJob>;
    let triggerQueue: Queue.Queue<{ fileUuid: string }>;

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
            (job) => job.name === 'fileEvent' && job.data.fileUuid === uuid,
        );
    };

    beforeAll(() => {
        copyQueue = new Queue<FileCopyJob>(FILE_COPY_QUEUE, { redis });
        triggerQueue = new Queue('trigger-queue', { redis });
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
            file: { uuid: original.uuid },
        });
        await copyQueue.pause();

        const copyUuid = await copyFile(user, original.uuid, targetMissionUuid);

        const accepted = await getFile(copyUuid);
        expect(accepted.state).toBe(FileState.UPLOADING);
        expect(accepted.filename).toBe('copy_me.bag');
        expect(accepted.topics?.map((topic) => topic.name)).toEqual(['/imu']);
        expect(accepted.copySourceUuid).toBe(original.uuid);
        expect(await objectExists(copyUuid)).toBe(false);
        expect(await createdEvents(copyUuid)).toHaveLength(0);

        await copyQueue.resume();
        const copy = await waitForCopy(copyUuid);

        expect(copy.state).toBe(FileState.OK);
        expect(copy.copySourceUuid).toBeNull();
        expect(copy.mission?.uuid).toBe(targetMissionUuid);
        expect(await missionOf(original.uuid)).toBe(sourceMissionUuid);
        const object = await s3Client.send(
            new GetObjectCommand({
                Bucket: environment.S3_DATA_BUCKET_NAME,
                Key: copyUuid,
            }),
        );
        expect(await object.Body?.transformToString()).toBe('copy me');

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

        await copyQueue.add(
            {
                copyUuid,
                sourceUuid: original.uuid,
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
        ).not.toBeNull();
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
        expect(copy.copySourceUuid).toBeNull();
        expect(await createdEvents(copyUuid)).toHaveLength(0);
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
            expect(row?.copySourceUuid).toBeNull();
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
            .getRepository(FileEntity)
            .update(original.uuid, { state: FileState.UPLOADING });

        const response = await copyFiles(
            user,
            [original.uuid],
            targetMissionUuid,
        );

        expect(response.status).toBe(409);
    }, 30_000);

    describe('Deleting the Source', () => {
        test('should return 409 and delete nothing while a copy is pending', async () => {
            const original = await createFileWithData(
                user,
                sourceMissionUuid,
                'source.bag',
            );
            const other = await createFileWithData(
                user,
                sourceMissionUuid,
                'other.bag',
            );
            await copyQueue.pause();
            const copyUuid = await copyFile(
                user,
                original.uuid,
                targetMissionUuid,
            );

            const one = await deleteOne(user, original.uuid);
            const many = await deleteMany(user, sourceMissionUuid, [
                other.uuid,
                original.uuid,
            ]);

            expect(one.status).toBe(409);
            const body = (await one.json()) as { message: string };
            expect(body.message).toBe(
                'This file is still being copied: 1 copy is not finished. ' +
                    'Nothing was deleted. Try again once the data is copied.',
            );
            expect(many.status).toBe(409);
            const { message } = (await many.json()) as { message: string };
            expect(message).toContain('1 of the 2 files is still being copied');
            expect(message).not.toContain('file_copy_target_mission');
            for (const { uuid } of [original, other]) {
                expect(await stateOf(uuid)).toBe(FileState.OK);
                expect(await objectExists(uuid)).toBe(true);
                expect(await deletedEvents(uuid)).toBe(0);
            }

            await copyQueue.resume();
            const copy = await waitForCopy(copyUuid);
            expect(copy.state).toBe(FileState.OK);
        }, 60_000);

        test('should delete the source once the copy is OK', async () => {
            const original = await createFileWithData(
                user,
                sourceMissionUuid,
                'copied.bag',
            );
            const copyUuid = await copyFile(
                user,
                original.uuid,
                targetMissionUuid,
            );
            await waitForCopy(copyUuid);

            await expectDeleteStatus(user, original.uuid, 200);

            expect(await objectExists(original.uuid)).toBe(false);
            expect(await objectExists(copyUuid)).toBe(true);
            expect(await deletedEvents(original.uuid)).toBe(1);
        }, 60_000);

        test('should delete the source once the copy failed', async () => {
            const original = await createFile(
                user,
                sourceMissionUuid,
                'failed.bag',
            );
            const copyUuid = await copyFile(
                user,
                original.uuid,
                targetMissionUuid,
            );
            const copy = await waitForCopy(copyUuid);
            expect(copy.state).toBe(FileState.ERROR);

            const deleted = await deleteMany(user, sourceMissionUuid, [
                original.uuid,
            ]);
            expect(deleted.status).toBe(200);
        }, 60_000);

        test('should delete the source once the copy is deleted', async () => {
            const original = await createFileWithData(
                user,
                sourceMissionUuid,
                'unwanted_copy.bag',
            );
            await copyQueue.pause();
            const copyUuid = await copyFile(
                user,
                original.uuid,
                targetMissionUuid,
            );
            await expectDeleteStatus(user, original.uuid, 409);

            await expectDeleteStatus(user, copyUuid, 200);

            await expectDeleteStatus(user, original.uuid, 200);
        }, 60_000);

        test('should delete the source together with its pending copy', async () => {
            const original = await createFileWithData(
                user,
                sourceMissionUuid,
                'both.bag',
            );
            await copyQueue.pause();
            const response = await copyFiles(
                user,
                [original.uuid],
                sourceMissionUuid,
                { [original.uuid]: 'both_copy.bag' },
            );
            const { fileUUIDs } = (await response.json()) as {
                fileUUIDs: string[];
            };

            const deleted = await deleteMany(user, sourceMissionUuid, [
                original.uuid,
                ...fileUUIDs,
            ]);

            expect(deleted.status).toBe(200);
        }, 60_000);

        test('should not delete the source through its upload job', async () => {
            const original = await createFileWithData(
                user,
                sourceMissionUuid,
                'ingested.bag',
            );
            const jobs = database.getRepository(IngestionJobEntity);
            const ingestionJob = await jobs.save({
                identifier: original.uuid,
                displayName: 'ingested.bag',
                state: QueueState.COMPLETED,
                location: FileLocation.S3,
                mission: { uuid: sourceMissionUuid },
                creator: { uuid: user.uuid },
            });
            const deleteJob = (): Promise<Response> =>
                sendJson(user, 'DELETE', `/files/queue/${ingestionJob.uuid}`, {
                    missionUUID: sourceMissionUuid,
                });
            await copyQueue.pause();
            const copyUuid = await copyFile(
                user,
                original.uuid,
                targetMissionUuid,
            );

            const refused = await deleteJob();
            expect(refused.status).toBe(409);

            expect(await stateOf(original.uuid)).toBe(FileState.OK);
            expect(await objectExists(original.uuid)).toBe(true);
            expect(await jobs.existsBy({ uuid: ingestionJob.uuid })).toBe(true);

            await copyQueue.resume();
            await waitForCopy(copyUuid);
            const accepted = await deleteJob();
            expect(accepted.status).toBe(200);
            expect(await objectExists(original.uuid)).toBe(false);
        }, 60_000);

        test('should not be blocked by a copy that ended without clearing its source', async () => {
            const original = await createFileWithData(
                user,
                sourceMissionUuid,
                'old_consumer.bag',
            );
            const copyUuid = await copyFile(
                user,
                original.uuid,
                targetMissionUuid,
            );
            await waitForCopy(copyUuid);
            await database
                .getRepository(FileEntity)
                .update(copyUuid, { copySourceUuid: original.uuid });

            await expectDeleteStatus(user, original.uuid, 200);
        }, 60_000);

        test('should move and rename the source while a copy is pending', async () => {
            const original = await createFileWithData(
                user,
                sourceMissionUuid,
                'moved.bag',
            );
            const file = await getFile(original.uuid);
            const elsewhere = await createMissionUsingPost(
                {
                    name: 'file_copy_elsewhere',
                    projectUUID: file.mission?.project?.uuid ?? '',
                    metadata: {},
                    ignoreMissingMetadata: true,
                },
                user,
            );
            await copyQueue.pause();
            const copyUuid = await copyFile(
                user,
                original.uuid,
                targetMissionUuid,
            );

            const moved = await sendJson(user, 'PATCH', '/files', {
                fileUUIDs: [original.uuid],
                missionUUID: elsewhere,
                renames: { [original.uuid]: 'moved_and_renamed.bag' },
            });
            expect(moved.status).toBe(200);
            await copyQueue.resume();

            const copy = await waitForCopy(copyUuid);
            expect(copy.state).toBe(FileState.OK);
            expect(await objectExists(copyUuid)).toBe(true);
            expect(await missionOf(original.uuid)).toBe(elsewhere);
            const source = await getFile(original.uuid);
            expect(source.filename).toBe('moved_and_renamed.bag');
        }, 60_000);

        test('should not accept a copy of a file that is being deleted', async () => {
            const original = await createFileWithData(
                user,
                sourceMissionUuid,
                'deleted_first.bag',
            );
            const pending = await database.transaction(async (manager) => {
                await manager.findOneOrFail(FileEntity, {
                    where: { uuid: original.uuid },
                    lock: { mode: 'pessimistic_write' },
                });
                // a promise in an object, or the transaction would wait for it
                const request = {
                    response: copyFiles(
                        user,
                        [original.uuid],
                        targetMissionUuid,
                    ),
                };
                await waitForLock();
                await manager.softDelete(FileEntity, original.uuid);
                return request;
            });

            const response = await pending.response;
            expect(response.status).toBe(404);
            expect(
                await database.getRepository(FileEntity).countBy({
                    mission: { uuid: targetMissionUuid },
                }),
            ).toBe(0);
        }, 60_000);

        test.each(['one file', 'many files'])(
            'should not delete a file whose copy is being accepted (%s)',
            async (route) => {
                const original = await createFileWithData(
                    user,
                    sourceMissionUuid,
                    'accepted_first.bag',
                );
                const pending = await database.transaction(async (manager) => {
                    await manager.findOneOrFail(FileEntity, {
                        where: { uuid: original.uuid },
                        lock: { mode: 'pessimistic_read' },
                    });
                    const request = {
                        response:
                            route === 'one file'
                                ? deleteOne(user, original.uuid)
                                : deleteMany(user, sourceMissionUuid, [
                                      original.uuid,
                                  ]),
                    };
                    await waitForLock();
                    await manager.save(
                        manager.create(FileEntity, {
                            filename: 'accepted_first.bag',
                            mission: { uuid: targetMissionUuid },
                            creator: { uuid: user.uuid },
                            date: new Date(),
                            type: FileType.BAG,
                            size: 1024,
                            state: FileState.UPLOADING,
                            copySourceUuid: original.uuid,
                        }),
                    );
                    return request;
                });

                const response = await pending.response;
                expect(response.status).toBe(409);
                expect(await stateOf(original.uuid)).toBe(FileState.OK);
                expect(await objectExists(original.uuid)).toBe(true);
            },
            60_000,
        );

        test('should never lose data if a file is copied and deleted at the same time', async () => {
            for (let round = 0; round < 10; round++) {
                const originals: FileEntity[] = [];
                for (const name of ['a', 'b', 'c']) {
                    originals.push(
                        await createFileWithData(
                            user,
                            sourceMissionUuid,
                            `${name}_${round.toString()}.bag`,
                        ),
                    );
                }
                const uuids = originals.map((file) => file.uuid);

                // the later the deletion starts, the more often the copy wins
                const copying = copyFiles(user, uuids, targetMissionUuid);
                await new Promise((resolve) => setTimeout(resolve, round * 5));
                const [copied, deleted] = await Promise.all([
                    copying,
                    deleteMany(user, sourceMissionUuid, [
                        ...uuids.slice(1),
                        ...uuids.slice(0, 1),
                    ]),
                ]);

                expect([202, 404]).toContain(copied.status);
                expect([200, 409]).toContain(deleted.status);
                if (copied.status === 202) {
                    const { fileUUIDs } = (await copied.json()) as {
                        fileUUIDs: string[];
                    };
                    for (const uuid of fileUUIDs) {
                        const copy = await waitForCopy(uuid);
                        expect(copy.state).toBe(FileState.OK);
                        expect(await objectExists(uuid)).toBe(true);
                    }
                } else {
                    expect(deleted.status).toBe(200);
                }
                if (deleted.status === 409) {
                    for (const uuid of uuids) {
                        expect(await objectExists(uuid)).toBe(true);
                    }
                }
            }
        }, 120_000);
    });
});
