import { PER_MISSION_LOOKUP_THRESHOLD } from '@/services/recent-projects';
import {
    AccessGroupEntity,
    FileEntity,
    MissionEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import {
    buildFile,
    insertFile,
} from '@kleinkram/backend-common/entities/file/file-version.helpers';
import { AccessGroupRights, FileType } from '@kleinkram/shared';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../auth/utilities';
import {
    createMissionUsingPost,
    createProjectUsingPost,
    getAuthHeaders,
} from '../utils/api-calls';
import { database } from '../utils/database-utilities';
import { setupDatabaseHooks } from '../utils/test-helpers';

interface RecentProjects {
    data: { uuid: string; name: string; updatedAt: string }[];
    count: number;
}

const HOUR = 60 * 60 * 1000;

/**
 * The recent projects as name and hours before the first one: the timestamp
 * columns have no time zone, so absolute times depend on the time zone of the
 * process that wrote them.
 */
const fetchRecent = async (
    user: UserEntity,
    take: number,
): Promise<[string, number][]> => {
    const response = await fetch(
        `${DEFAULT_URL}/projects/recent?take=${take.toString()}`,
        {
            method: 'GET',
            headers: getAuthHeaders(user),
        },
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as RecentProjects;
    const first = new Date(body.data[0]?.updatedAt ?? 0).getTime();
    return body.data.map((project) => [
        project.name,
        (first - new Date(project.updatedAt).getTime()) / HOUR,
    ]);
};

/** One point in time, as the database's own text, see {@link fetchRecent}. */
const databaseNow = async (): Promise<string> => {
    const [{ now }] = (await database.query(
        `SELECT localtimestamp::text AS "now"`,
    )) as [{ now: string }];
    return now;
};

const setUpdatedAt = async (
    table: 'project' | 'mission' | 'file_entity',
    uuid: string,
    hoursBefore: number,
    reference: string,
): Promise<void> => {
    await database.query(
        `UPDATE "${table}" SET "updatedAt" = $1::timestamp - $2 * interval '1 hour' WHERE "uuid" = $3`,
        [reference, hoursBefore, uuid],
    );
};

/**
 * The service switches between two queries depending on how many missions the
 * user can read, so every case runs once below and once above that number.
 */
describe.each([
    ['few missions', 0],
    ['many missions', PER_MISSION_LOOKUP_THRESHOLD],
])('Recent projects (%s)', (_, extraMissions) => {
    setupDatabaseHooks();

    let admin: UserEntity;
    let reader: UserEntity;

    beforeEach(async () => {
        const adminData = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        );
        admin = adminData.user;
        const readerData = await generateAndFetchDatabaseUser(
            'external',
            'user',
        );
        reader = readerData.user;
        const readerGroup = await database
            .getRepository(AccessGroupEntity)
            .findOneOrFail({ where: { name: reader.name } });

        const createProject = async (
            name: string,
            readable: boolean,
        ): Promise<{ project: string; mission: string }> => {
            const project = await createProjectUsingPost(
                {
                    name,
                    description: 'recent projects test',
                    requiredMetadataTypes: [],
                    accessGroups: readable
                        ? [
                              {
                                  rights: AccessGroupRights.READ,
                                  accessGroupUUID: readerGroup.uuid,
                              },
                          ]
                        : [],
                },
                admin,
            );
            const mission = await createMissionUsingPost(
                {
                    name: `${name}_mission`,
                    projectUUID: project,
                    metadata: {},
                    ignoreMissingMetadata: true,
                },
                admin,
            );
            return { project, mission };
        };
        const createFile = async (
            mission: string,
            filename: string,
        ): Promise<string> => {
            const file = await insertFile(
                database.getRepository(FileEntity).manager,
                buildFile({
                    filename,
                    mission: { uuid: mission },
                    creator: { uuid: admin.uuid },
                    date: new Date(),
                    type: FileType.BAG,
                    size: 1024,
                }),
            );
            return file.uuid;
        };

        const byFile = await createProject('by_file', true);
        const byMission = await createProject('by_mission', true);
        const byProject = await createProject('by_project', true);
        const hidden = await createProject('hidden', false);

        const byFileFile = await createFile(byFile.mission, 'a.bag');
        const deletedFile = await createFile(byProject.mission, 'deleted.bag');
        const oldFile = await createFile(byProject.mission, 'old.bag');
        const hiddenFile = await createFile(hidden.mission, 'hidden.bag');

        if (extraMissions > 0) {
            await database.getRepository(MissionEntity).insert(
                Array.from({ length: extraMissions }, (_unused, index) => ({
                    name: `extra_${index.toString()}`,
                    project: { uuid: byFile.project },
                    creator: { uuid: admin.uuid },
                })),
            );
        }

        // everything old, then the changes each case is about
        const reference = await databaseNow();
        for (const table of ['project', 'mission', 'file_entity']) {
            await database.query(
                `UPDATE "${table}" SET "updatedAt" = $1::timestamp - interval '10 days'`,
                [reference],
            );
        }
        await setUpdatedAt('file_entity', hiddenFile, 0.5, reference);
        await setUpdatedAt('file_entity', byFileFile, 1, reference);
        await setUpdatedAt('mission', byMission.mission, 2, reference);
        await setUpdatedAt('project', byProject.project, 3, reference);
        await setUpdatedAt('file_entity', oldFile, 4, reference);
        // a deleted file does not count, however recent
        await database.query(
            `UPDATE "file_entity" SET "updatedAt" = $1::timestamp, "deletedAt" = $1::timestamp WHERE "uuid" = $2`,
            [reference, deletedFile],
        );
    }, 120_000);

    test('should order the readable projects by their latest change', async () => {
        expect(await fetchRecent(reader, 10)).toEqual([
            ['by_file', 0],
            ['by_mission', 1],
            ['by_project', 2],
        ]);
    }, 30_000);

    test('should return only the first `take` projects', async () => {
        expect(await fetchRecent(reader, 2)).toEqual([
            ['by_file', 0],
            ['by_mission', 1],
        ]);
    }, 30_000);

    test('should not let the newer files of a hidden project take a place', async () => {
        expect(await fetchRecent(reader, 1)).toEqual([['by_file', 0]]);
    }, 30_000);

    test('should include every project for an admin', async () => {
        expect(await fetchRecent(admin, 4)).toEqual([
            ['hidden', 0],
            ['by_file', 0.5],
            ['by_mission', 1.5],
            ['by_project', 2.5],
        ]);
    }, 30_000);
});
