import { appVersion } from '@/app-version';
import { ActionTriggerEntity } from '@kleinkram/backend-common/entities/action/action-trigger.entity';
import { ActionEntity } from '@kleinkram/backend-common/entities/action/action.entity';
import { FileVersionEntity } from '@kleinkram/backend-common/entities/file/file-version.entity';
import {
    buildFile,
    insertFile,
    MissionDeletedError,
} from '@kleinkram/backend-common/entities/file/file-version.helpers';
import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import { IngestionJobEntity } from '@kleinkram/backend-common/entities/file/ingestion-job.entity';
import { MissionEntity } from '@kleinkram/backend-common/entities/mission/mission.entity';
import { ProjectEventEntity } from '@kleinkram/backend-common/entities/project/project-event.entity';
import { UserEntity } from '@kleinkram/backend-common/entities/user/user.entity';
import {
    AccessGroupRights,
    ActionState,
    FileType,
    MAX_MISSIONS_PER_DELETE,
    ProjectEventType,
    TriggerType,
} from '@kleinkram/shared';
import { randomUUID } from 'node:crypto';
import { EntityManager, In, IsNull, QueryRunner } from 'typeorm';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../auth/utilities';
import {
    createActionUsingPost,
    createMissionUsingPost,
    createProjectUsingPost,
    getAuthHeaders,
} from '../utils/api-calls';
import { database } from '../utils/database-utilities';
import {
    createActionApiKey,
    createMockWorker,
    setupDatabaseHooks,
    setupTestEnvironment,
} from '../utils/test-helpers';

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

const liveFileCount = (missionUuids: string[]): Promise<number> =>
    database
        .getRepository(FileEntity)
        .countBy({ mission: { uuid: In(missionUuids) } });

/**
 * Deletes the missions, confirming the files they hold now unless the test
 * names another count.
 */
const deleteMissions = async (
    user: UserEntity,
    missionUUIDs: string[],
    expectedFileCount?: number,
): Promise<{ status: number; json: unknown }> =>
    send(user, 'DELETE', '/missions', {
        missionUUIDs,
        expectedFileCount:
            expectedFileCount ?? (await liveFileCount(missionUUIDs)),
    });

const createMission = (
    user: UserEntity,
    projectUuid: string,
    name: string,
): Promise<string> =>
    createMissionUsingPost(
        {
            name,
            projectUUID: projectUuid,
            metadata: {},
            ignoreMissingMetadata: true,
        },
        user,
    );

const addFiles = async (
    user: UserEntity,
    missionUuid: string,
    count: number,
): Promise<string[]> => {
    const uuids: string[] = [];
    // in batches: one insert per file is slow, all at once floods the pool
    for (let start = 0; start < count; start += 50) {
        const batch = await Promise.all(
            Array.from(
                { length: Math.min(50, count - start) },
                async (_, index) => {
                    const file = await insertFile(
                        database.manager,
                        buildTestFile(
                            user,
                            missionUuid,
                            `file_${String(start + index)}.bag`,
                        ),
                    );
                    return file.uuid;
                },
            ),
        );
        uuids.push(...batch);
    }
    return uuids;
};

const buildTestFile = (
    user: UserEntity,
    missionUuid: string,
    filename: string,
): FileEntity =>
    buildFile({
        filename,
        mission: { uuid: missionUuid },
        creator: { uuid: user.uuid },
        type: FileType.BAG,
        size: 1024,
        date: new Date(),
    });

const openRunners = new Set<QueryRunner>();

/**
 * A transaction of its own, held open until `finish` commits it. One a test
 * leaves open is rolled back after it, so its locks block no other test.
 */
const openTransaction = async (): Promise<{
    manager: EntityManager;
    finish: () => Promise<void>;
}> => {
    const runner = database.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    openRunners.add(runner);
    return {
        manager: runner.manager,
        finish: async (): Promise<void> => {
            openRunners.delete(runner);
            try {
                await runner.commitTransaction();
            } finally {
                await runner.release();
            }
        },
    };
};

/** Resolves once some statement waits for a lock, e.g. a deletion. */
const untilSomeoneWaitsForALock = async (): Promise<void> => {
    for (let attempt = 0; attempt < 100; attempt++) {
        const rows: unknown[] = await database.query(
            `SELECT 1 FROM pg_stat_activity
             WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        );
        if (rows.length > 0) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error('Nothing waited for a lock');
};

const remainingMissions = (uuids: string[]): Promise<number> =>
    database.getRepository(MissionEntity).countBy({ uuid: In(uuids) });

const remainingFiles = (uuids: string[]): Promise<number> =>
    database.getRepository(FileEntity).countBy({ uuid: In(uuids) });

describe('Mission Bulk Deletion', () => {
    setupDatabaseHooks();

    afterEach(async () => {
        for (const runner of openRunners) {
            await runner.rollbackTransaction();
            await runner.release();
        }
        openRunners.clear();
    });

    test('should delete the missions with their files and schedule the files for purging', async () => {
        const { user, projectUuid, missionUuid } = await setupTestEnvironment();
        const otherMission = await createMission(user, projectUuid, 'second');
        const keptMission = await createMission(user, projectUuid, 'kept');
        const files = [
            ...(await addFiles(user, missionUuid, 2)),
            ...(await addFiles(user, otherMission, 1)),
        ];
        const keptFiles = await addFiles(user, keptMission, 1);

        const response = await deleteMissions(user, [
            missionUuid,
            otherMission,
        ]);

        expect(response.status).toBe(200);
        expect(await remainingMissions([missionUuid, otherMission])).toBe(0);
        expect(await remainingFiles(files)).toBe(0);
        const unscheduled = await database
            .getRepository(FileVersionEntity)
            .count({
                where: { fileUuid: In(files), purgeAfter: IsNull() },
                withDeleted: true,
            });
        expect(unscheduled).toBe(0);
        expect(await remainingMissions([keptMission])).toBe(1);
        expect(await remainingFiles(keptFiles)).toBe(1);
    });

    test('should record one event per mission with the number of its files', async () => {
        const { user, projectUuid, missionUuid } = await setupTestEnvironment();
        const emptyMission = await createMission(user, projectUuid, 'empty');
        await addFiles(user, missionUuid, 2);

        await deleteMissions(user, [missionUuid, emptyMission]);

        const events = await database.getRepository(ProjectEventEntity).find({
            where: { type: ProjectEventType.MISSION_DELETED },
        });
        const recorded = events.map((event) => [
            event.missionName,
            event.details,
        ]);
        expect(recorded).toHaveLength(2);
        expect(recorded).toEqual(
            expect.arrayContaining([
                ['empty', {}],
                ['test_mission', { files: 2 }],
            ]),
        );
    });

    test('should show the number of deleted files in the audit log of the project', async () => {
        const { user, projectUuid, missionUuid } = await setupTestEnvironment();
        await addFiles(user, missionUuid, 2);
        await deleteMissions(user, [missionUuid]);

        const response = await send(
            user,
            'GET',
            `/projects/${projectUuid}/audit-log`,
        );

        expect(response.status).toBe(200);
        const entries = (
            response.json as {
                data: {
                    type: ProjectEventType;
                    details: Record<string, unknown>;
                }[];
            }
        ).data;
        expect(
            entries.find(
                ({ type }) => type === ProjectEventType.MISSION_DELETED,
            )?.details,
        ).toEqual({ files: 2 });
    });

    test('should delete the triggers and the ingestion jobs of the missions', async () => {
        const { user, projectUuid, missionUuid } = await setupTestEnvironment();
        await createMockWorker('bulk-delete-worker');
        const templateUuid = await createActionUsingPost(
            {
                name: 'bulk-delete-template',
                description: 'desc',
                accessRights: AccessGroupRights.READ,
                dockerImage: 'hello-world',
                maxRuntime: 10,
                cpuCores: 1,
                cpuMemory: 2,
                gpuMemory: 0,
            },
            user,
        );
        const trigger = await send(user, 'POST', '/triggers', {
            name: 'bulk-delete-webhook',
            description: 'desc',
            missionUuid,
            templateUuid,
            type: TriggerType.WEBHOOK,
            config: {},
        });
        expect(trigger.status).toBe(201);
        const triggerUuid = (trigger.json as { uuid: string }).uuid;
        const job = await database.getRepository(IngestionJobEntity).save({
            identifier: randomUUID(),
            displayName: 'pending.bag',
            mission: { uuid: missionUuid },
        });
        const keptMission = await createMission(user, projectUuid, 'kept');

        const response = await deleteMissions(user, [missionUuid]);

        expect(response.status).toBe(200);
        expect(
            await database
                .getRepository(ActionTriggerEntity)
                .countBy({ uuid: triggerUuid }),
        ).toBe(0);
        expect(
            await database
                .getRepository(IngestionJobEntity)
                .countBy({ uuid: job.uuid }),
        ).toBe(0);
        expect(await remainingMissions([keptMission])).toBe(1);
    });

    test('should delete more files than one statement takes', async () => {
        const { user, missionUuid } = await setupTestEnvironment();
        const files = await addFiles(user, missionUuid, 1001);

        const response = await deleteMissions(user, [missionUuid]);

        expect(response.status).toBe(200);
        expect(await remainingFiles(files)).toBe(0);
        const unscheduled = await database
            .getRepository(FileVersionEntity)
            .count({
                where: { fileUuid: In(files), purgeAfter: IsNull() },
                withDeleted: true,
            });
        expect(unscheduled).toBe(0);
    }, 120_000);

    test('should accept a mission listed twice', async () => {
        const { user, missionUuid } = await setupTestEnvironment();

        const response = await deleteMissions(user, [missionUuid, missionUuid]);

        expect(response.status).toBe(200);
        expect(await remainingMissions([missionUuid])).toBe(0);
    });

    test('if the user may not delete one of the missions, should return 403 and delete none', async () => {
        const { user: owner } = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        );
        const { user } = await generateAndFetchDatabaseUser('internal', 'user');
        const createProject = (name: string, rights: AccessGroupRights) =>
            createProjectUsingPost(
                {
                    name,
                    description: 'desc',
                    requiredMetadataTypes: [],
                    accessGroups: [{ userUuid: user.uuid, rights }],
                },
                owner,
            );
        const deletable = await createMission(
            owner,
            await createProject('deletable', AccessGroupRights.DELETE),
            'deletable',
        );
        const readable = await createMission(
            owner,
            await createProject('readable', AccessGroupRights.READ),
            'readable',
        );
        const files = await addFiles(owner, deletable, 1);

        const allowed = await deleteMissions(user, [deletable]);
        expect(allowed.status).toBe(200);

        const kept = await createMission(
            owner,
            await createProject('kept', AccessGroupRights.DELETE),
            'kept',
        );
        const response = await deleteMissions(user, [kept, readable]);

        expect(response.status).toBe(403);
        expect(await remainingMissions([kept, readable])).toBe(2);
        expect(await remainingFiles(files)).toBe(0);
    });

    test('if an action runs in one of the missions, should return 409 naming it and delete none', async () => {
        const { user, projectUuid, missionUuid } = await setupTestEnvironment();
        await createMockWorker('bulk-delete-worker');
        const busyMission = await createMission(user, projectUuid, 'busy');
        const templateUuid = await createActionUsingPost(
            {
                name: 'bulk-delete-template',
                description: 'desc',
                accessRights: AccessGroupRights.READ,
                dockerImage: 'hello-world',
                maxRuntime: 10,
                cpuCores: 1,
                cpuMemory: 2,
                gpuMemory: 0,
            },
            user,
        );
        const submitted = await send(user, 'POST', '/actions', {
            missionUUID: busyMission,
            templateUUID: templateUuid,
        });
        expect(submitted.status).toBeLessThan(300);
        // nothing schedules actions in tests: mark it as running
        await database.getRepository(ActionEntity).update(
            {
                uuid: (submitted.json as { actionUUID: string }).actionUUID,
            },
            { state: ActionState.PROCESSING },
        );
        const files = await addFiles(user, missionUuid, 1);

        const response = await deleteMissions(user, [missionUuid, busyMission]);

        expect(response.status).toBe(409);
        expect((response.json as { message: string }).message).toBe(
            '1 action is still running in busy. Cancel it or wait until it finishes.',
        );
        expect(await remainingMissions([missionUuid, busyMission])).toBe(2);
        expect(await remainingFiles(files)).toBe(1);
    });

    test('if a mission does not exist, should return 404 and delete none', async () => {
        const { user, missionUuid } = await setupTestEnvironment();

        const response = await deleteMissions(user, [
            missionUuid,
            randomUUID(),
        ]);

        expect(response.status).toBe(404);
        expect(await remainingMissions([missionUuid])).toBe(1);
    });

    test('if the missions hold more files than the caller expects, should return 409 and delete none', async () => {
        const { user, missionUuid } = await setupTestEnvironment();
        const files = await addFiles(user, missionUuid, 2);

        const response = await deleteMissions(user, [missionUuid], 1);

        expect(response.status).toBe(409);
        expect((response.json as { message: string }).message).toBe(
            'The missions contain 2 files, not 1 file. None were deleted. Check the files and try again.',
        );
        expect(await remainingMissions([missionUuid])).toBe(1);
        expect(await remainingFiles(files)).toBe(2);
    });

    test('if the missions hold fewer files than the caller expects, should return 409 and delete none', async () => {
        const { user, missionUuid } = await setupTestEnvironment();
        const files = await addFiles(user, missionUuid, 1);

        const response = await deleteMissions(user, [missionUuid], 2);

        expect(response.status).toBe(409);
        expect(await remainingMissions([missionUuid])).toBe(1);
        expect(await remainingFiles(files)).toBe(1);
    });

    test('if the request does not name the expected file count, should return 400', async () => {
        const { user, missionUuid } = await setupTestEnvironment();

        const response = await send(user, 'DELETE', '/missions', {
            missionUUIDs: [missionUuid],
        });

        expect(response.status).toBe(400);
        expect(await remainingMissions([missionUuid])).toBe(1);
    });

    test('if the request lists too many missions, should return 400', async () => {
        const { user, missionUuid } = await setupTestEnvironment();
        const listed = [
            missionUuid,
            ...Array.from({ length: MAX_MISSIONS_PER_DELETE }, () =>
                randomUUID(),
            ),
        ];

        const response = await deleteMissions(user, listed);

        expect(response.status).toBe(400);
        expect(await remainingMissions([missionUuid])).toBe(1);
    });

    test('if the request lists no missions, should return 403', async () => {
        const { user } = await setupTestEnvironment();

        const response = await deleteMissions(user, []);

        expect(response.status).toBe(403);
    });

    test('if a mission has files, should keep rejecting its deletion by uuid', async () => {
        const { user, missionUuid } = await setupTestEnvironment();
        await addFiles(user, missionUuid, 1);

        const response = await send(user, 'DELETE', `/missions/${missionUuid}`);

        expect(response.status).toBe(409);
        expect(await remainingMissions([missionUuid])).toBe(1);
    });
    test('if a file is added while the missions are deleted, should return 409 and delete nothing', async () => {
        const { user, missionUuid } = await setupTestEnvironment();
        const upload = await openTransaction();
        const { uuid: fileUuid } = await insertFile(
            upload.manager,
            buildTestFile(user, missionUuid, 'late.bag'),
        );

        const deletion = deleteMissions(user, [missionUuid], 0);
        await untilSomeoneWaitsForALock();
        await upload.finish();

        const { status } = await deletion;
        expect(status).toBe(409);
        expect(await remainingMissions([missionUuid])).toBe(1);
        expect(await remainingFiles([fileUuid])).toBe(1);
    });

    test('if a file the caller counted is added while the missions are deleted, should delete it as well', async () => {
        const { user, missionUuid } = await setupTestEnvironment();
        const upload = await openTransaction();
        const { uuid: fileUuid } = await insertFile(
            upload.manager,
            buildTestFile(user, missionUuid, 'late.bag'),
        );

        const deletion = deleteMissions(user, [missionUuid], 1);
        await untilSomeoneWaitsForALock();
        await upload.finish();

        const { status } = await deletion;
        expect(status).toBe(200);
        expect(await remainingFiles([fileUuid])).toBe(0);
    });

    test('if a file is added while its mission is deleted by uuid, should return 409 and delete neither', async () => {
        const { user, missionUuid } = await setupTestEnvironment();
        const upload = await openTransaction();
        const { uuid: fileUuid } = await insertFile(
            upload.manager,
            buildTestFile(user, missionUuid, 'late.bag'),
        );

        const deletion = send(user, 'DELETE', `/missions/${missionUuid}`);
        await untilSomeoneWaitsForALock();
        await upload.finish();

        const { status } = await deletion;
        expect(status).toBe(409);
        expect(await remainingMissions([missionUuid])).toBe(1);
        expect(await remainingFiles([fileUuid])).toBe(1);
    });

    test('if the mission was deleted, should not add a file to it', async () => {
        const { user, missionUuid } = await setupTestEnvironment();
        const { status } = await deleteMissions(user, [missionUuid]);
        expect(status).toBe(200);

        await expect(
            insertFile(
                database.manager,
                buildTestFile(user, missionUuid, 'late.bag'),
            ),
        ).rejects.toBeInstanceOf(MissionDeletedError);
        expect(
            await database
                .getRepository(FileEntity)
                .countBy({ mission: { uuid: missionUuid } }),
        ).toBe(0);
    });

    test('if a file is moved out of a mission while it is deleted, should wait for the move and keep the file', async () => {
        const { user, projectUuid, missionUuid } = await setupTestEnvironment();
        const target = await createMission(user, projectUuid, 'target');
        const [fileUuid = ''] = await addFiles(user, missionUuid, 1);
        // what a move takes, in its order: the file, then both missions
        const move = await openTransaction();
        await move.manager.query(
            `SELECT 1 FROM file_entity WHERE uuid = $1 FOR NO KEY UPDATE`,
            [fileUuid],
        );
        await move.manager.update(
            FileEntity,
            { uuid: fileUuid },
            { mission: { uuid: target } },
        );

        // the caller sees the file in the target mission
        const deletion = deleteMissions(user, [missionUuid], 0);
        await untilSomeoneWaitsForALock();
        await move.manager.query(
            `SELECT 1 FROM mission WHERE uuid = ANY($1::uuid[])
             ORDER BY uuid FOR NO KEY UPDATE`,
            [[missionUuid, target]],
        );
        await move.finish();

        const { status } = await deletion;
        expect(status).toBe(200);
        const file = await database.getRepository(FileEntity).findOne({
            where: { uuid: fileUuid },
            relations: { mission: true },
        });
        expect(file?.mission?.uuid).toBe(target);
    });
});

const deleteWithKey = async (
    key: string,
    missionUUIDs: string[],
): Promise<number> => {
    const response = await fetch(`${DEFAULT_URL}/missions`, {
        method: 'DELETE',
        headers: {
            // eslint-disable-next-line @typescript-eslint/naming-convention
            'Content-Type': 'application/json',
            // eslint-disable-next-line @typescript-eslint/naming-convention
            'kleinkram-client-version': appVersion,
            // eslint-disable-next-line @typescript-eslint/naming-convention
            'x-api-key': key,
        },
        body: JSON.stringify({ missionUUIDs, expectedFileCount: 0 }),
    });
    return response.status;
};

describe('Mission Bulk Deletion with API keys', () => {
    setupDatabaseHooks();

    let owner: UserEntity;
    let projectA: string;
    let missionA1: string;
    let missionA2: string;
    let missionB: string;

    beforeEach(async () => {
        ({ user: owner } = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        ));
        const createProject = (name: string): Promise<string> =>
            createProjectUsingPost(
                { name, description: 'desc', requiredMetadataTypes: [] },
                owner,
            );
        projectA = await createProject('key_project_a');
        const projectB = await createProject('key_project_b');
        missionA1 = await createMission(owner, projectA, 'mission_a1');
        missionA2 = await createMission(owner, projectA, 'mission_a2');
        missionB = await createMission(owner, projectB, 'mission_b');
    });

    const createPersonalKey = async (
        scope: Record<string, unknown>,
    ): Promise<string> => {
        const response = await send(owner, 'POST', '/api-keys', {
            name: 'bulk delete key',
            expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
            rights: AccessGroupRights.DELETE,
            ...scope,
        });
        expect(response.status).toBe(201);
        return (response.json as { key: string }).key;
    };

    test('if an action key lists a mission besides its own, should return 403 and delete none', async () => {
        const { apikey } = await createActionApiKey({
            missionUuid: missionA1,
            userUuid: owner.uuid,
            rights: AccessGroupRights.DELETE,
        });

        const status = await deleteWithKey(apikey, [missionA1, missionA2]);

        expect(status).toBe(403);
        expect(await remainingMissions([missionA1, missionA2])).toBe(2);
    });

    test('if an action key lists its own mission, should return 409 because its action runs', async () => {
        const { apikey } = await createActionApiKey({
            missionUuid: missionA1,
            userUuid: owner.uuid,
            rights: AccessGroupRights.DELETE,
        });

        const status = await deleteWithKey(apikey, [missionA1]);

        expect(status).toBe(409);
        expect(await remainingMissions([missionA1])).toBe(1);
    });

    test('if a personal key lists a mission outside its scope, should return 403 and delete none', async () => {
        const key = await createPersonalKey({ projectUuids: [projectA] });

        const status = await deleteWithKey(key, [missionA1, missionB]);

        expect(status).toBe(403);
        expect(await remainingMissions([missionA1, missionB])).toBe(2);
    });

    test('if a personal key lists only missions in its scope, should delete them', async () => {
        const key = await createPersonalKey({ projectUuids: [projectA] });

        const status = await deleteWithKey(key, [missionA1, missionA2]);

        expect(status).toBe(200);
        expect(await remainingMissions([missionA1, missionA2])).toBe(0);
    });

    test('if a personal key only reads, should return 403', async () => {
        const key = await createPersonalKey({
            allProjects: true,
            rights: AccessGroupRights.READ,
        });

        const status = await deleteWithKey(key, [missionA1]);

        expect(status).toBe(403);
        expect(await remainingMissions([missionA1])).toBe(1);
    });
});
