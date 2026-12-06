import { FileEntity, UserEntity } from '@kleinkram/backend-common';
import {
    buildFile,
    insertFile,
} from '@kleinkram/backend-common/entities/file/file-version.helpers';
import { DataType, FileType } from '@kleinkram/shared';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../auth/utilities';
import {
    createMetadataTypeUsingPost,
    createMissionUsingPost,
    createProjectUsingPost,
    getAuthHeaders,
} from '../utils/api-calls';
import { database } from '../utils/database-utilities';
import { setupDatabaseHooks } from '../utils/test-helpers';

interface MissionDetail {
    uuid: string;
    filesCount: number;
    size: number;
    files?: unknown;
    metadata: { value: string; name: string }[];
}

const fetchMission = async (
    user: UserEntity,
    uuid: string,
): Promise<MissionDetail> => {
    const response = await fetch(`${DEFAULT_URL}/missions/${uuid}`, {
        method: 'GET',
        headers: getAuthHeaders(user),
    });
    expect(response.status).toBe(200);
    return (await response.json()) as MissionDetail;
};

describe('Mission Detail', () => {
    setupDatabaseHooks();

    let admin: UserEntity;
    let projectUuid: string;
    let missionUuid: string;

    const createFile = async (filename: string, size: number) =>
        insertFile(
            database.getRepository(FileEntity).manager,
            buildFile({
                filename,
                mission: { uuid: missionUuid },
                creator: { uuid: admin.uuid },
                date: new Date(),
                type: FileType.BAG,
                size,
            }),
        );

    beforeEach(async () => {
        const adminData = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        );
        admin = adminData.user;
        projectUuid = await createProjectUsingPost(
            {
                name: 'mission_detail_project',
                description: 'mission detail test',
                requiredMetadataTypes: [],
            },
            admin,
        );
        const metadataTypes = await Promise.all(
            ['location', 'robot', 'weather'].map((name) =>
                createMetadataTypeUsingPost(
                    { type: DataType.STRING, name },
                    admin,
                    projectUuid,
                ),
            ),
        );
        missionUuid = await createMissionUsingPost(
            {
                name: 'mission_detail_mission',
                projectUUID: projectUuid,
                metadata: Object.fromEntries(
                    metadataTypes.map((uuid, index) => [
                        uuid,
                        `value_${String(index)}`,
                    ]),
                ),
                ignoreMissingMetadata: true,
            },
            admin,
        );
    });

    test('should return the file count and size instead of the files', async () => {
        await createFile('a.bag', 100);
        await createFile('b.bag', 250);
        await createFile('c.bag', 50);

        const mission = await fetchMission(admin, missionUuid);

        expect(mission.uuid).toBe(missionUuid);
        expect(mission.filesCount).toBe(3);
        expect(mission.size).toBe(400);
        expect(mission).not.toHaveProperty('files');
    });

    test('should return each metadata value once if the mission has several files', async () => {
        await createFile('a.bag', 100);
        await createFile('b.bag', 100);

        const mission = await fetchMission(admin, missionUuid);

        expect(mission.metadata.map((metadata) => metadata.value)).toEqual(
            expect.arrayContaining(['value_0', 'value_1', 'value_2']),
        );
        expect(mission.metadata).toHaveLength(3);
    });

    test('if a file is deleted, should leave it out of the count and size', async () => {
        await createFile('kept.bag', 100);
        const deleted = await createFile('deleted.bag', 900);
        await database.getRepository(FileEntity).softDelete(deleted.uuid);

        const mission = await fetchMission(admin, missionUuid);

        expect(mission.filesCount).toBe(1);
        expect(mission.size).toBe(100);
    });

    test('if the mission has no files, should return zero files and size', async () => {
        const mission = await fetchMission(admin, missionUuid);

        expect(mission.filesCount).toBe(0);
        expect(mission.size).toBe(0);
    });
});
