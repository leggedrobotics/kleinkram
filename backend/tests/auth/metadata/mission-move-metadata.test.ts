import { UserEntity } from '@kleinkram/backend-common';
import { DataType, UserRole } from '@kleinkram/shared';
import {
    createMissionUsingPost,
    createProjectUsingPost,
    getAuthHeaders,
    getProjectMetadataTypeUuid,
} from '../../utils/api-calls';
import {
    database,
    getUserFromDatabase,
    mockDatabaseUser,
} from '../../utils/database-utilities';
import { setupDatabaseHooks } from '../../utils/test-helpers';
import { DEFAULT_URL } from '../utilities';

interface TestMission {
    project: { uuid: string };
    metadata: { type: { uuid: string; name: string }; value: unknown }[];
}

interface TestProject {
    metadataTypes: { uuid: string; name: string; required: boolean }[];
}

const jsonHeaders = (user: UserEntity): Record<string, string> => ({
    ...getAuthHeaders(user),
    // eslint-disable-next-line @typescript-eslint/naming-convention
    'Content-Type': 'application/json',
});

const getJson = async <T>(user: UserEntity, path: string): Promise<T> => {
    const response = await fetch(`${DEFAULT_URL}${path}`, {
        headers: getAuthHeaders(user),
    });
    expect(response.status).toBe(200);
    return (await response.json()) as T;
};

const move = async (
    user: UserEntity,
    missionUuid: string,
    projectUuid: string,
): Promise<Response> =>
    fetch(
        `${DEFAULT_URL}/missions/${missionUuid}/move?projectUUID=${projectUuid}`,
        { method: 'POST', headers: getAuthHeaders(user) },
    );

/**
 * Metadata fields belong to one project, so moving a mission moves its
 * values to the target project's fields of the same name.
 */
describe('Mission move with metadata', () => {
    setupDatabaseHooks();

    let user: UserEntity;
    let sourceProject: string;
    let missionUuid: string;

    beforeEach(async () => {
        user = await getUserFromDatabase(
            await mockDatabaseUser(
                'metadata-move@kleinkram.dev',
                'Metadata Move User',
                UserRole.ADMIN,
            ),
        );
        sourceProject = await createProjectUsingPost(
            {
                name: 'move_source',
                description: 'd',
                metadataTypes: [
                    { name: 'robot', type: DataType.STRING, required: true },
                    { name: 'speed', type: DataType.NUMBER },
                ],
            },
            user,
        );
        missionUuid = await createMissionUsingPost(
            {
                name: 'moved_mission',
                projectUUID: sourceProject,
                metadata: {
                    [await getProjectMetadataTypeUuid(
                        sourceProject,
                        'robot',
                        user,
                    )]: 'ANYmal',
                    [await getProjectMetadataTypeUuid(
                        sourceProject,
                        'speed',
                        user,
                    )]: '1.5',
                },
            },
            user,
        );
    });

    test('should move the values to the target fields and create missing ones', async () => {
        const targetProject = await createProjectUsingPost(
            {
                name: 'move_target',
                description: 'd',
                metadataTypes: [{ name: 'Robot', type: DataType.STRING }],
            },
            user,
        );
        const targetRobot = await getProjectMetadataTypeUuid(
            targetProject,
            'robot',
            user,
        );

        const response = await move(user, missionUuid, targetProject);
        expect(response.status).toBeLessThan(300);

        const mission = await getJson<TestMission>(
            user,
            `/missions/${missionUuid}`,
        );
        expect(mission.project.uuid).toBe(targetProject);
        const target = await getJson<TestProject>(
            user,
            `/projects/${targetProject}`,
        );
        const targetUuids = new Set(target.metadataTypes.map((t) => t.uuid));
        expect(mission.metadata).toHaveLength(2);
        for (const value of mission.metadata) {
            expect(targetUuids.has(value.type.uuid)).toBe(true);
        }
        expect(
            mission.metadata.find((m) => m.type.uuid === targetRobot)?.value,
        ).toBe('ANYmal');
        // `speed` was created in the target, as an optional field
        expect(
            target.metadataTypes.find((t) => t.name === 'speed')?.required,
        ).toBe(false);

        // the moved values can be saved again in the new project
        const update = await fetch(
            `${DEFAULT_URL}/missions/${missionUuid}/metadata`,
            {
                method: 'POST',
                headers: jsonHeaders(user),
                body: JSON.stringify({
                    metadata: Object.fromEntries(
                        mission.metadata.map((m) => [
                            m.type.uuid,
                            String(m.value),
                        ]),
                    ),
                }),
            },
        );
        expect(update.status).toBeLessThan(300);
    });

    test('should not move a mission if the target has a field of another type', async () => {
        const targetProject = await createProjectUsingPost(
            {
                name: 'move_conflict',
                description: 'd',
                metadataTypes: [{ name: 'speed', type: DataType.STRING }],
            },
            user,
        );

        const response = await move(user, missionUuid, targetProject);
        expect(response.status).toBe(409);

        const mission = await getJson<TestMission>(
            user,
            `/missions/${missionUuid}`,
        );
        expect(mission.project.uuid).toBe(sourceProject);
        const target = await getJson<TestProject>(
            user,
            `/projects/${targetProject}`,
        );
        expect(target.metadataTypes.map((t) => t.name)).toEqual(['speed']);
    });

    test('should wait for a type change of a target field that is in progress', async () => {
        const targetProject = await createProjectUsingPost(
            {
                name: 'move_racing',
                description: 'd',
                metadataTypes: [{ name: 'speed', type: DataType.NUMBER }],
            },
            user,
        );
        const targetSpeed = await getProjectMetadataTypeUuid(
            targetProject,
            'speed',
            user,
        );

        // a type change in progress: it holds the field's row lock and
        // has counted no values yet
        const change = database.createQueryRunner();
        await change.connect();
        await change.startTransaction();
        let moving: Promise<Response> | undefined;
        try {
            await change.query(
                'SELECT uuid FROM metadata_type WHERE uuid = $1 FOR UPDATE',
                [targetSpeed],
            );
            moving = move(user, missionUuid, targetProject);
            await new Promise((resolve) => setTimeout(resolve, 500));
            const counted = (await change.query(
                'SELECT count(*)::int AS count FROM metadata WHERE "metadataTypeUuid" = $1',
                [targetSpeed],
            )) as { count: number }[];
            expect(counted[0]?.count).toBe(0);
            await change.query(
                `UPDATE metadata_type SET datatype = 'STRING' WHERE uuid = $1`,
                [targetSpeed],
            );
            await change.commitTransaction();
        } finally {
            if (change.isTransactionActive) await change.rollbackTransaction();
            await change.release();
        }

        // the move waited and saw the new type: NUMBER values don't fit
        const response = await moving;
        expect(response.status).toBe(409);
        const mission = await getJson<TestMission>(
            user,
            `/missions/${missionUuid}`,
        );
        expect(mission.project.uuid).toBe(sourceProject);
    });

    test('should have the unique index on field names that concurrent moves rely on', async () => {
        // the test stack builds its schema with synchronize, which skips this
        // index; the API creates it on startup in DEV
        const indexes = await database.query<{ indexname: string }[]>(
            `SELECT indexname FROM pg_indexes WHERE tablename = 'metadata_type'`,
        );
        expect(indexes.map((index) => index.indexname)).toContain(
            'IDX_metadata_type_project_lower_name',
        );
    });

    test('should move two missions at once that both need a new field', async () => {
        const secondMission = await createMissionUsingPost(
            {
                name: 'moved_mission_2',
                projectUUID: sourceProject,
                metadata: {
                    [await getProjectMetadataTypeUuid(
                        sourceProject,
                        'robot',
                        user,
                    )]: 'ANYmal D',
                    [await getProjectMetadataTypeUuid(
                        sourceProject,
                        'speed',
                        user,
                    )]: '2',
                },
            },
            user,
        );
        const targetProject = await createProjectUsingPost(
            {
                name: 'move_parallel',
                description: 'd',
                metadataTypes: [{ name: 'robot', type: DataType.STRING }],
            },
            user,
        );

        // both moves create `speed` in the target
        const responses = await Promise.all(
            [missionUuid, secondMission].map(async (uuid) =>
                move(user, uuid, targetProject),
            ),
        );
        expect(responses.map((response) => response.status)).toEqual([
            201, 201,
        ]);

        const target = await getJson<TestProject>(
            user,
            `/projects/${targetProject}`,
        );
        const speed = target.metadataTypes.filter((t) => t.name === 'speed');
        expect(speed).toHaveLength(1);
        for (const uuid of [missionUuid, secondMission]) {
            const mission = await getJson<TestMission>(
                user,
                `/missions/${uuid}`,
            );
            expect(
                mission.metadata.find((m) => m.type.name === 'speed')?.type
                    .uuid,
            ).toBe(speed[0]?.uuid);
        }
    });
});
