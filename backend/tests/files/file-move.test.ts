import {
    GetObjectCommand,
    PutObjectCommand,
    S3Client,
} from '@aws-sdk/client-s3';
import {
    FileEntity,
    FileEventEntity,
    TopicEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import {
    buildFile,
    insertFile,
} from '@kleinkram/backend-common/entities/file/file-version.helpers';
import environment from '@kleinkram/backend-common/environment';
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

const s3Client = new S3Client({
    endpoint: `http://${environment.S3_ENDPOINT || 'localhost'}:9000`,
    forcePathStyle: true,
    region: 'us-east-1',
    credentials: {
        accessKeyId: environment.S3_ACCESS_KEY,
        secretAccessKey: environment.S3_SECRET_KEY,
    },
});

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

async function moveFiles(
    user: UserEntity,
    fileUUIDs: string[],
    missionUUID: string,
    renames?: Record<string, string>,
): Promise<Response> {
    return sendJson(user, 'PATCH', '/files', {
        fileUUIDs,
        missionUUID,
        ...(renames ? { renames } : {}),
    });
}

async function copyFiles(
    user: UserEntity,
    fileUUIDs: string[],
    missionUUID: string,
    renames?: Record<string, string>,
): Promise<Response> {
    return sendJson(user, 'POST', '/files/copy', {
        fileUUIDs,
        missionUUID,
        ...(renames ? { renames } : {}),
    });
}

async function missionOf(fileUuid: string): Promise<string | undefined> {
    const file = await database.getRepository(FileEntity).findOneOrFail({
        where: { uuid: fileUuid },
        relations: { mission: true },
    });
    return file.mission?.uuid;
}

/**
 * `PATCH /files` moves files into another mission, also into a mission of
 * another project. The move is all-or-nothing.
 */
describe('Move Files', () => {
    setupDatabaseHooks();

    let user: UserEntity;
    let sourceProjectUuid: string;
    let sourceMissionUuid: string;
    let targetMissionUuid: string;

    beforeEach(async () => {
        const environment = await setupTestEnvironment(
            'test-file-move@leggedrobotics.com',
            'File Move User',
            UserRole.ADMIN,
        );
        user = environment.user;
        sourceProjectUuid = environment.projectUuid;
        sourceMissionUuid = environment.missionUuid;

        const targetProjectUuid = await createProjectUsingPost(
            {
                name: 'file_move_target_project',
                description: 'Target of moved files',
                requiredMetadataTypes: [],
            },
            user,
        );
        targetMissionUuid = await createMissionUsingPost(
            {
                name: 'file_move_target_mission',
                projectUUID: targetProjectUuid,
                metadata: {},
                ignoreMissingMetadata: true,
            },
            user,
        );
    });

    test('should move files into a mission of another project', async () => {
        const first = await createFile(user, sourceMissionUuid, 'a.bag');
        const second = await createFile(user, sourceMissionUuid, 'b.bag');

        const response = await moveFiles(
            user,
            [first.uuid, second.uuid],
            targetMissionUuid,
        );

        expect(response.status).toBe(200);
        expect(await missionOf(first.uuid)).toBe(targetMissionUuid);
        expect(await missionOf(second.uuid)).toBe(targetMissionUuid);
    }, 30_000);

    test('should return 409 and move no file if a filename exists in the target mission', async () => {
        const free = await createFile(user, sourceMissionUuid, 'free.bag');
        const clashing = await createFile(user, sourceMissionUuid, 'taken.bag');
        await createFile(user, targetMissionUuid, 'taken.bag');

        const response = await moveFiles(
            user,
            [free.uuid, clashing.uuid],
            targetMissionUuid,
        );

        expect(response.status).toBe(409);
        const body = (await response.json()) as { message: string };
        expect(body.message).toContain('taken.bag');
        expect(await missionOf(free.uuid)).toBe(sourceMissionUuid);
        expect(await missionOf(clashing.uuid)).toBe(sourceMissionUuid);
    }, 30_000);

    test('should return 409 if two moved files share a filename', async () => {
        const otherMissionUuid = await createMissionUsingPost(
            {
                name: 'file_move_other_source',
                projectUUID: sourceProjectUuid,
                metadata: {},
                ignoreMissingMetadata: true,
            },
            user,
        );
        const first = await createFile(user, sourceMissionUuid, 'same.bag');
        const second = await createFile(user, otherMissionUuid, 'same.bag');

        const response = await moveFiles(
            user,
            [first.uuid, second.uuid],
            targetMissionUuid,
        );

        expect(response.status).toBe(409);
        expect(await missionOf(first.uuid)).toBe(sourceMissionUuid);
        expect(await missionOf(second.uuid)).toBe(otherMissionUuid);
    }, 30_000);

    test('should move a file under a new name to resolve a conflict', async () => {
        const clashing = await createFile(user, sourceMissionUuid, 'taken.bag');
        await createFile(user, targetMissionUuid, 'taken.bag');

        const response = await moveFiles(
            user,
            [clashing.uuid],
            targetMissionUuid,
            {
                [clashing.uuid]: 'taken_1.bag',
            },
        );

        expect(response.status).toBe(200);
        const moved = await database.getRepository(FileEntity).findOneOrFail({
            where: { uuid: clashing.uuid },
            relations: { mission: true },
        });
        expect(moved.mission?.uuid).toBe(targetMissionUuid);
        expect(moved.filename).toBe('taken_1.bag');
    }, 30_000);

    test('should move and rename files named by an uppercase uuid', async () => {
        const first = await createFile(user, sourceMissionUuid, 'a.bag');
        const second = await createFile(user, sourceMissionUuid, 'b.bag');

        const response = await moveFiles(
            user,
            [first.uuid.toUpperCase(), second.uuid],
            targetMissionUuid.toUpperCase(),
            { [first.uuid.toUpperCase()]: 'renamed.bag' },
        );

        expect(response.status).toBe(200);
        expect(await missionOf(first.uuid)).toBe(targetMissionUuid);
        expect(await missionOf(second.uuid)).toBe(targetMissionUuid);
        const moved = await database
            .getRepository(FileEntity)
            .findOneByOrFail({ uuid: first.uuid });
        expect(moved.filename).toBe('renamed.bag');
    }, 30_000);

    test('should move a file once if it is named in both cases', async () => {
        const file = await createFile(user, sourceMissionUuid, 'a.bag');

        const response = await moveFiles(
            user,
            [file.uuid, file.uuid.toUpperCase()],
            targetMissionUuid,
        );

        expect(response.status).toBe(200);
        expect(await missionOf(file.uuid)).toBe(targetMissionUuid);
    }, 30_000);

    test('should keep files that already are in a mission named by an uppercase uuid', async () => {
        const file = await createFile(user, sourceMissionUuid, 'a.bag');

        const response = await moveFiles(
            user,
            [file.uuid],
            sourceMissionUuid.toUpperCase(),
        );

        expect(response.status).toBe(200);
        expect(await missionOf(file.uuid)).toBe(sourceMissionUuid);
    }, 30_000);

    test('should return 400 if a rename changes the extension', async () => {
        const file = await createFile(user, sourceMissionUuid, 'a.bag');

        const response = await moveFiles(user, [file.uuid], targetMissionUuid, {
            [file.uuid]: 'a.mcap',
        });

        expect(response.status).toBe(400);
        expect(await missionOf(file.uuid)).toBe(sourceMissionUuid);
    }, 30_000);

    test('should return 400 if a rename is not a string', async () => {
        const file = await createFile(user, sourceMissionUuid, 'a.bag');

        const response = await sendJson(user, 'PATCH', '/files', {
            fileUUIDs: [file.uuid],
            missionUUID: targetMissionUuid,
            renames: { [file.uuid]: null },
        });

        expect(response.status).toBe(400);
        expect(await missionOf(file.uuid)).toBe(sourceMissionUuid);
    }, 30_000);

    test('should copy a file with its data and topics and keep the original', async () => {
        const original = await createFile(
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
        await s3Client.send(
            new PutObjectCommand({
                Bucket: environment.S3_DATA_BUCKET_NAME,
                Key: original.uuid,
                Body: Buffer.from('copy me'),
            }),
        );

        const response = await copyFiles(
            user,
            [original.uuid],
            targetMissionUuid,
        );

        expect(response.status).toBe(201);
        const { fileUUIDs } = (await response.json()) as {
            fileUUIDs: string[];
        };
        expect(fileUUIDs).toHaveLength(1);
        const copyUuid = fileUUIDs[0] ?? '';

        expect(await missionOf(original.uuid)).toBe(sourceMissionUuid);
        const copy = await database.getRepository(FileEntity).findOneOrFail({
            where: { uuid: copyUuid },
            relations: { mission: true, activeVersion: { topics: true } },
        });
        expect(copy.mission?.uuid).toBe(targetMissionUuid);
        expect(copy.filename).toBe('copy_me.bag');
        expect(copy.state).toBe(FileState.OK);
        expect(copy.topics?.map((topic) => topic.name)).toEqual(['/imu']);

        const object = await s3Client.send(
            new GetObjectCommand({
                Bucket: environment.S3_DATA_BUCKET_NAME,
                Key: copyUuid,
            }),
        );
        expect(await object.Body?.transformToString()).toBe('copy me');
    }, 30_000);

    test('should copy and rename a file named by an uppercase uuid', async () => {
        const original = await createFile(user, sourceMissionUuid, 'copy.bag');
        await s3Client.send(
            new PutObjectCommand({
                Bucket: environment.S3_DATA_BUCKET_NAME,
                Key: original.uuid,
                Body: Buffer.from('copy me'),
            }),
        );

        const response = await copyFiles(
            user,
            [original.uuid.toUpperCase()],
            targetMissionUuid.toUpperCase(),
            { [original.uuid.toUpperCase()]: 'renamed_copy.bag' },
        );

        expect(response.status).toBe(201);
        const { fileUUIDs } = (await response.json()) as {
            fileUUIDs: string[];
        };
        expect(fileUUIDs).toHaveLength(1);
        const copy = await database.getRepository(FileEntity).findOneOrFail({
            where: { uuid: fileUUIDs[0] ?? '' },
            relations: { mission: true },
        });
        expect(copy.mission?.uuid).toBe(targetMissionUuid);
        expect(copy.filename).toBe('renamed_copy.bag');
        expect(copy.state).toBe(FileState.OK);
    }, 30_000);

    test('should return 409 when copying into the same mission without a rename', async () => {
        const original = await createFile(user, sourceMissionUuid, 'twin.bag');

        const response = await copyFiles(
            user,
            [original.uuid],
            sourceMissionUuid,
        );

        expect(response.status).toBe(409);
    }, 30_000);

    test('should list which filenames already exist in a mission', async () => {
        await createFile(user, targetMissionUuid, 'exists.bag');

        const response = await sendJson(user, 'POST', '/files/existingNames', {
            missionUUID: targetMissionUuid,
            filenames: ['exists.bag', 'free.bag'],
        });

        expect(response.status).toBe(201);
        expect(await response.json()).toEqual({ filenames: ['exists.bag'] });
    }, 30_000);

    test('should return 409 when the update endpoint moves a file onto a taken name', async () => {
        const file = await createFile(user, sourceMissionUuid, 'taken.bag');
        await createFile(user, targetMissionUuid, 'taken.bag');

        const response = await sendJson(user, 'PUT', `/files/${file.uuid}`, {
            uuid: file.uuid,
            filename: file.filename,
            date: file.date,
            missionUuid: targetMissionUuid,
            categories: [],
        });

        expect(response.status).toBe(409);
        expect(await missionOf(file.uuid)).toBe(sourceMissionUuid);
    }, 30_000);

    test('should roll back every file if a later write of the move fails', async () => {
        const first = await createFile(
            user,
            sourceMissionUuid,
            'rollback_a.bag',
        );
        const second = await createFile(
            user,
            sourceMissionUuid,
            'rollback_b.bag',
        );

        // The name checks pass. Then the second file update inside the
        // transaction fails like a unique violation would.
        await database.query(String.raw`
            CREATE OR REPLACE FUNCTION test_fail_second_move() RETURNS trigger AS $$
            DECLARE moved int;
            BEGIN
                IF NEW.filename LIKE 'rollback\_%' AND NEW."missionUuid" IS DISTINCT FROM OLD."missionUuid" THEN
                    moved := coalesce(nullif(current_setting('test.moved', true), ''), '0')::int + 1;
                    PERFORM set_config('test.moved', moved::text, true);
                    IF moved >= 2 THEN
                        RAISE unique_violation USING MESSAGE = 'forced failure';
                    END IF;
                END IF;
                RETURN NEW;
            END $$ LANGUAGE plpgsql;
            CREATE TRIGGER test_fail_second_move BEFORE UPDATE ON file_entity
                FOR EACH ROW EXECUTE FUNCTION test_fail_second_move();
        `);

        try {
            const response = await moveFiles(
                user,
                [first.uuid, second.uuid],
                targetMissionUuid,
            );

            expect(response.status).toBe(409);
        } finally {
            await database.query(`
                DROP TRIGGER IF EXISTS test_fail_second_move ON file_entity;
                DROP FUNCTION IF EXISTS test_fail_second_move();
            `);
        }

        expect(await missionOf(first.uuid)).toBe(sourceMissionUuid);
        expect(await missionOf(second.uuid)).toBe(sourceMissionUuid);
        const moveEvents = await database.getRepository(FileEventEntity).count({
            where: [
                { file: { uuid: first.uuid }, type: FileEventType.MOVED },
                { file: { uuid: second.uuid }, type: FileEventType.MOVED },
            ],
        });
        expect(moveEvents).toBe(0);
    }, 30_000);
});
