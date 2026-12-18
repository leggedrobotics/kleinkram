import { ActionTriggerEntity } from '@kleinkram/backend-common/entities/action/action-trigger.entity';
import { ActionEntity } from '@kleinkram/backend-common/entities/action/action.entity';
import { FileVersionEntity } from '@kleinkram/backend-common/entities/file/file-version.entity';
import {
    buildFile,
    insertFile,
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
import { In, IsNull } from 'typeorm';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../auth/utilities';
import {
    createActionUsingPost,
    createMissionUsingPost,
    createProjectUsingPost,
    getAuthHeaders,
} from '../utils/api-calls';
import { database } from '../utils/database-utilities';
import {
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

const deleteMissions = (
    user: UserEntity,
    missionUUIDs: string[],
): Promise<{ status: number; json: unknown }> =>
    send(user, 'DELETE', '/missions', { missionUUIDs });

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
                        buildFile({
                            filename: `file_${String(start + index)}.bag`,
                            mission: { uuid: missionUuid },
                            creator: { uuid: user.uuid },
                            type: FileType.BAG,
                            size: 1024,
                            date: new Date(),
                        }),
                    );
                    return file.uuid;
                },
            ),
        );
        uuids.push(...batch);
    }
    return uuids;
};

const remainingMissions = (uuids: string[]): Promise<number> =>
    database.getRepository(MissionEntity).countBy({ uuid: In(uuids) });

const remainingFiles = (uuids: string[]): Promise<number> =>
    database.getRepository(FileEntity).countBy({ uuid: In(uuids) });

describe('Mission Bulk Deletion', () => {
    setupDatabaseHooks();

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
});
