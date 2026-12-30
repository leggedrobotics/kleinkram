import {
    ApiKeyEntity,
    ApiKeyPrefix,
    FileEntity,
    issueApiKey,
    MissionEntity,
    ProjectEntity,
} from '@kleinkram/backend-common';
import {
    buildFile,
    insertFile,
} from '@kleinkram/backend-common/entities/file/file-version.helpers';
import {
    confirmVersion,
    reserveVersion,
    settleVersion,
} from '@kleinkram/backend-common/entities/file/file-version.transitions';
import {
    AccessGroupRights,
    DataType,
    FileType,
    KeyTypes,
    UserRole,
} from '@kleinkram/shared';
import { DEFAULT_URL } from '../auth/utilities';
import {
    createMetadataTypeUsingPost,
    createMissionUsingPost,
    createProjectUsingPost,
    getAuthHeaders,
    uploadFile,
} from '../utils/api-calls';
import { database } from '../utils/database-utilities';
import {
    setupDatabaseHooks,
    setupTestEnvironment,
} from '../utils/test-helpers';

describe('Comprehensive API Query Parameters Tests', () => {
    setupDatabaseHooks();

    test('should support all project query parameters (take, skip, sortBy, sortOrder, projectUuids, projectPatterns, creatorUuid, exactMatch)', async () => {
        const { user, projectUuid } = await setupTestEnvironment(
            'proj-params@leggedrobotics.com',
            'Project Params User',
        );

        // 1. Create a second project for sorting/filtering tests
        await createProjectUsingPost(
            {
                name: 'another_project_for_sorting',
                description: 'another desc',
                requiredMetadataTypes: [],
            },
            user,
        );

        // 2. Fetch projects with sortBy=name and sortOrder=ASC
        const response1 = await fetch(
            `${DEFAULT_URL}/projects?take=10&skip=0&sortBy=name&sortOrder=asc`,
            {
                method: 'GET',
                headers: getAuthHeaders(user),
            },
        );
        expect(response1.status).toBe(200);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        const json1 = await response1.json();
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        expect(json1.data.length).toBe(2);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        expect(json1.data[0].name).toBe('another_project_for_sorting'); // 'a' comes before 't'

        // 3. Fetch projects with sortBy=rights and sortOrder=asc
        const responseRights = await fetch(
            `${DEFAULT_URL}/projects?take=10&skip=0&sortBy=rights&sortOrder=asc`,
            {
                method: 'GET',
                headers: getAuthHeaders(user),
            },
        );
        expect(responseRights.status).toBe(200);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        const jsonRights = await responseRights.json();
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        expect(jsonRights.data.length).toBe(2);

        // 4. Filter by projectUuids
        const response2 = await fetch(
            `${DEFAULT_URL}/projects?projectUuids=${projectUuid}`,
            {
                method: 'GET',
                headers: getAuthHeaders(user),
            },
        );
        expect(response2.status).toBe(200);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        const json2 = await response2.json();
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        expect(json2.data.length).toBe(1);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        expect(json2.data[0].uuid).toBe(projectUuid);

        // 5. Filter by projectPatterns
        const response3 = await fetch(
            `${DEFAULT_URL}/projects?projectPatterns=another`,
            {
                method: 'GET',
                headers: getAuthHeaders(user),
            },
        );
        expect(response3.status).toBe(200);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        const json3 = await response3.json();
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        expect(json3.data.length).toBe(1);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        expect(json3.data[0].name).toBe('another_project_for_sorting');

        // 6. Filter by creatorUuid
        const response4 = await fetch(
            `${DEFAULT_URL}/projects?creatorUuid=${user.uuid}`,
            {
                method: 'GET',
                headers: getAuthHeaders(user),
            },
        );
        expect(response4.status).toBe(200);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        const json4 = await response4.json();
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        expect(json4.data.length).toBe(2);

        // 7. Filter by exactMatch=true
        const response5 = await fetch(
            `${DEFAULT_URL}/projects?projectPatterns=another_project_for_sorting&exactMatch=true`,
            {
                method: 'GET',
                headers: getAuthHeaders(user),
            },
        );
        expect(response5.status).toBe(200);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        const json5 = await response5.json();
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        expect(json5.data.length).toBe(1);
    });

    test('should sort projects by size (sortBy=size)', async () => {
        const { user, projectUuid, missionUuid } = await setupTestEnvironment(
            'proj-size@leggedrobotics.com',
            'Project Size User',
        );

        // A second project, holding a considerably bigger file than the first
        const biggerProjectUuid = await createProjectUsingPost(
            {
                name: 'bigger_project',
                description: 'holds the bigger file',
                requiredMetadataTypes: [],
            },
            user,
        );
        const biggerMissionUuid = await createMissionUsingPost(
            {
                name: 'bigger_mission',
                projectUUID: biggerProjectUuid,
                metadata: {},
                ignoreMissingMetadata: true,
            },
            user,
        );

        const fileRepository = database.getRepository(FileEntity);
        await insertFile(
            fileRepository.manager,
            buildFile({
                filename: 'small.bag',
                mission: { uuid: missionUuid },
                creator: { uuid: user.uuid },
                date: new Date(),
                type: FileType.BAG,
                size: 1024,
            }),
        );
        await insertFile(
            fileRepository.manager,
            buildFile({
                filename: 'big.bag',
                mission: { uuid: biggerMissionUuid },
                creator: { uuid: user.uuid },
                date: new Date(),
                type: FileType.BAG,
                size: 2048,
            }),
        );

        const fetchSorted = async (
            sortOrder: string,
            take = 10,
            skip = 0,
        ): Promise<{ uuid: string; size: number }[]> => {
            const response = await fetch(
                `${DEFAULT_URL}/projects?take=${String(take)}&skip=${String(skip)}&sortBy=size&sortOrder=${sortOrder}`,
                {
                    method: 'GET',
                    headers: getAuthHeaders(user),
                },
            );
            expect(response.status).toBe(200);
            const json = (await response.json()) as {
                data: { uuid: string; size: number }[];
            };
            return json.data;
        };

        const ascending = await fetchSorted('asc');
        expect(ascending.map((project) => project.uuid)).toEqual([
            projectUuid,
            biggerProjectUuid,
        ]);
        expect(ascending.map((project) => project.size)).toEqual([1024, 2048]);

        const descending = await fetchSorted('desc');
        expect(descending.map((project) => project.uuid)).toEqual([
            biggerProjectUuid,
            projectUuid,
        ]);
        expect(descending.map((project) => project.size)).toEqual([2048, 1024]);

        // Two more projects without any files, so that half the projects tie at
        // a size of zero: paging has to stay stable despite the tie.
        for (const name of ['empty_project_a', 'empty_project_b']) {
            await createProjectUsingPost(
                { name, description: 'no files', requiredMetadataTypes: [] },
                user,
            );
        }

        const pagedUuids = [
            ...(await fetchSorted('asc', 2, 0)),
            ...(await fetchSorted('asc', 2, 2)),
        ].map((project) => project.uuid);
        expect(pagedUuids).toHaveLength(4);
        expect(new Set(pagedUuids).size).toBe(4);
        expect(pagedUuids.slice(2)).toEqual([projectUuid, biggerProjectUuid]);

        const pagedDescending = [
            ...(await fetchSorted('desc', 3, 0)),
            ...(await fetchSorted('desc', 3, 3)),
        ].map((project) => project.uuid);
        // projects of the same size are sorted by uuid in both directions
        expect(pagedDescending).toEqual([
            biggerProjectUuid,
            projectUuid,
            ...pagedUuids.slice(0, 2),
        ]);
    });

    test('if projects are filtered, should sort only the matching and visible ones by size (sortBy=size)', async () => {
        const { user } = await setupTestEnvironment(
            'proj-size-filter@leggedrobotics.com',
            'Project Size Filter User',
            UserRole.USER,
        );
        const addFile = async (
            missionUuid: string,
            size: number,
        ): Promise<unknown> =>
            insertFile(
                database.manager,
                buildFile({
                    filename: 'data.bag',
                    mission: { uuid: missionUuid },
                    creator: { uuid: user.uuid },
                    date: new Date(),
                    type: FileType.BAG,
                    size,
                }),
            );
        for (const [name, size] of [
            ['sized_small', 100],
            ['sized_large', 300],
            ['sized_medium', 200],
            ['other_project', 1000],
        ] as const) {
            const projectUUID = await createProjectUsingPost(
                {
                    name,
                    description: name,
                    metadataTypes: [
                        { type: DataType.STRING, name: 'a', required: true },
                        { type: DataType.STRING, name: 'b', required: true },
                    ],
                },
                user,
            );
            const missionUuid = await createMissionUsingPost(
                {
                    name: 'mission',
                    projectUUID,
                    metadata: {},
                    ignoreMissingMetadata: true,
                },
                user,
            );
            await addFile(missionUuid, size);
        }

        // matches the filter, but nobody has access to it
        const hiddenProject = await database.getRepository(ProjectEntity).save({
            name: 'sized_hidden',
            description: 'hidden',
            creator: { uuid: user.uuid },
        });
        const hiddenMission = await database.getRepository(MissionEntity).save({
            name: 'mission',
            project: { uuid: hiddenProject.uuid },
            creator: { uuid: user.uuid },
        });
        await addFile(hiddenMission.uuid, 5000);

        const response = await fetch(
            `${DEFAULT_URL}/projects?take=2&skip=1&sortBy=size&sortOrder=desc&projectPatterns=sized_*`,
            { method: 'GET', headers: getAuthHeaders(user) },
        );
        expect(response.status).toBe(200);
        const page = (await response.json()) as {
            data: {
                name: string;
                size: number;
                creator: { uuid: string };
                requiredMetadataTypes: unknown[];
            }[];
            count: number;
        };
        expect(page.count).toBe(3);
        expect(
            page.data.map((project) => ({
                name: project.name,
                size: project.size,
                creatorUuid: project.creator.uuid,
                fields: project.requiredMetadataTypes.length,
            })),
        ).toEqual([
            {
                name: 'sized_medium',
                size: 200,
                creatorUuid: user.uuid,
                fields: 2,
            },
            {
                name: 'sized_small',
                size: 100,
                creatorUuid: user.uuid,
                fields: 2,
            },
        ]);
    });

    test('if take is 0, should return the same projects for every sort key', async () => {
        const { user } = await setupTestEnvironment(
            'proj-take-zero@leggedrobotics.com',
            'Project Take Zero User',
        );
        for (const name of ['project_a', 'project_b']) {
            await createProjectUsingPost(
                { name, description: name, requiredMetadataTypes: [] },
                user,
            );
        }

        for (const skip of [0, 1]) {
            const [bySize, byName] = await Promise.all(
                ['size', 'name'].map(async (sortBy) => {
                    const response = await fetch(
                        `${DEFAULT_URL}/projects?take=0&skip=${String(skip)}&sortBy=${sortBy}`,
                        { method: 'GET', headers: getAuthHeaders(user) },
                    );
                    expect(response.status).toBe(200);
                    const page = (await response.json()) as {
                        data: { uuid: string }[];
                        count: number;
                    };
                    expect(page.count).toBe(3);
                    return new Set(page.data.map((project) => project.uuid));
                }),
            );
            expect(bySize).toEqual(byName);
        }
    });

    test('if files are deleted, replaced or in deleted missions, should sort projects by the size of their active files (sortBy=size)', async () => {
        const { user, projectUuid: emptyProjectUuid } =
            await setupTestEnvironment(
                'proj-size-active@leggedrobotics.com',
                'Project Active Size User',
            );
        const fileRepository = database.getRepository(FileEntity);

        const createProject = async (name: string): Promise<string> =>
            createProjectUsingPost(
                { name, description: name, requiredMetadataTypes: [] },
                user,
            );
        const createMission = async (
            name: string,
            projectUuid: string,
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
        const addFile = async (
            filename: string,
            missionUuid: string,
            size: number,
        ): Promise<FileEntity> =>
            insertFile(
                fileRepository.manager,
                buildFile({
                    filename,
                    mission: { uuid: missionUuid },
                    creator: { uuid: user.uuid },
                    date: new Date(),
                    type: FileType.BAG,
                    size,
                }),
            );

        // Its size is below that of the next project, but three times its size
        // is above: counting the files once per metadata field changes the order.
        const metadataProjectUuid = await createProject('metadata_project');
        for (const name of ['field_a', 'field_b', 'field_c']) {
            await createMetadataTypeUsingPost(
                { name, type: DataType.STRING },
                user,
                metadataProjectUuid,
            );
        }
        await addFile(
            'metadata.bag',
            await createMission('metadata_mission', metadataProjectUuid),
            150,
        );

        // Only the active version counts, not the bigger one it replaced.
        const replacedProjectUuid = await createProject('replaced_project');
        const replacedFile = await addFile(
            'replaced.bag',
            await createMission('replaced_mission', replacedProjectUuid),
            50_000,
        );
        const newVersion = await reserveVersion(
            database.manager,
            replacedFile.uuid,
            { type: FileType.BAG },
        );
        await confirmVersion(database.manager, newVersion, { size: 300 });
        expect(await settleVersion(database.manager, newVersion.uuid)).toBe(
            true,
        );

        // Files of a deleted mission do not count.
        const deletedMissionProjectUuid = await createProject(
            'deleted_mission_project',
        );
        await addFile(
            'kept.bag',
            await createMission('kept_mission', deletedMissionProjectUuid),
            200,
        );
        const deletedMissionUuid = await createMission(
            'deleted_mission',
            deletedMissionProjectUuid,
        );
        await addFile('in_deleted_mission.bag', deletedMissionUuid, 70_000);
        await database
            .getRepository(MissionEntity)
            .softDelete(deletedMissionUuid);

        // Deleted files do not count.
        const deletedFileProjectUuid = await createProject(
            'deleted_file_project',
        );
        const deletedFileMissionUuid = await createMission(
            'deleted_file_mission',
            deletedFileProjectUuid,
        );
        await addFile('live.bag', deletedFileMissionUuid, 100);
        const deletedFile = await addFile(
            'deleted.bag',
            deletedFileMissionUuid,
            90_000,
        );
        await fileRepository.softDelete(deletedFile.uuid);

        // A project without missions; the setup project has a mission without
        // files. Both have a size of 0 and tie, ordered by uuid.
        const noMissionProjectUuid = await createProject('no_mission_project');
        // eslint-disable-next-line unicorn/no-array-sort
        const emptyProjects = [emptyProjectUuid, noMissionProjectUuid].sort();

        const fetchSorted = async (
            sortOrder: string,
        ): Promise<{ uuid: string; size: number }[]> => {
            const response = await fetch(
                `${DEFAULT_URL}/projects?take=10&skip=0&sortBy=size&sortOrder=${sortOrder}`,
                { headers: getAuthHeaders(user) },
            );
            expect(response.status).toBe(200);
            const json = (await response.json()) as {
                data: { uuid: string; size: number }[];
            };
            return json.data;
        };

        const descending = await fetchSorted('desc');
        expect(descending.map((project) => project.uuid)).toEqual([
            replacedProjectUuid,
            deletedMissionProjectUuid,
            metadataProjectUuid,
            deletedFileProjectUuid,
            ...emptyProjects,
        ]);
        expect(descending.map((project) => project.size)).toEqual([
            300, 200, 150, 100, 0, 0,
        ]);

        const ascending = await fetchSorted('asc');
        expect(ascending.map((project) => project.uuid)).toEqual([
            ...emptyProjects,
            deletedFileProjectUuid,
            metadataProjectUuid,
            deletedMissionProjectUuid,
            replacedProjectUuid,
        ]);
        expect(ascending.map((project) => project.size)).toEqual([
            0, 0, 100, 150, 200, 300,
        ]);
    });

    test('should sort projects by mission count (sortBy=nrOfMissions)', async () => {
        // The setup project holds a single mission
        const { user, projectUuid } = await setupTestEnvironment(
            'proj-missions@leggedrobotics.com',
            'Project Mission Count User',
        );

        // A second project, holding two missions
        const busyProjectUuid = await createProjectUsingPost(
            {
                name: 'busy_project',
                description: 'holds two missions',
                requiredMetadataTypes: [],
            },
            user,
        );
        for (const name of ['busy_mission_a', 'busy_mission_b']) {
            await createMissionUsingPost(
                {
                    name,
                    projectUUID: busyProjectUuid,
                    metadata: {},
                    ignoreMissingMetadata: true,
                },
                user,
            );
        }

        const fetchSorted = async (
            sortOrder: string,
            take = 10,
            skip = 0,
        ): Promise<{ uuid: string; missionCount: number }[]> => {
            const response = await fetch(
                `${DEFAULT_URL}/projects?take=${String(take)}&skip=${String(skip)}&sortBy=nrOfMissions&sortOrder=${sortOrder}`,
                {
                    method: 'GET',
                    headers: getAuthHeaders(user),
                },
            );
            expect(response.status).toBe(200);
            const json = (await response.json()) as {
                data: { uuid: string; missionCount: number }[];
            };
            return json.data;
        };

        const ascending = await fetchSorted('asc');
        expect(ascending.map((project) => project.uuid)).toEqual([
            projectUuid,
            busyProjectUuid,
        ]);
        expect(ascending.map((project) => project.missionCount)).toEqual([
            1, 2,
        ]);

        const descending = await fetchSorted('desc');
        expect(descending.map((project) => project.uuid)).toEqual([
            busyProjectUuid,
            projectUuid,
        ]);
        expect(descending.map((project) => project.missionCount)).toEqual([
            2, 1,
        ]);

        // Two more projects without any mission, so that half the projects tie
        // at a count of zero: paging has to stay stable despite the tie.
        for (const name of ['empty_project_a', 'empty_project_b']) {
            await createProjectUsingPost(
                { name, description: 'no missions', requiredMetadataTypes: [] },
                user,
            );
        }

        const pagedUuids = [
            ...(await fetchSorted('asc', 2, 0)),
            ...(await fetchSorted('asc', 2, 2)),
        ].map((project) => project.uuid);
        expect(pagedUuids).toHaveLength(4);
        expect(new Set(pagedUuids).size).toBe(4);
        expect(pagedUuids.slice(2)).toEqual([projectUuid, busyProjectUuid]);
    });

    test('should support all mission query parameters (take, skip, sortBy, sortDirection, projectUuid, uuid, missionUuids, missionPatterns, minimal)', async () => {
        const { user, projectUuid, missionUuid } = await setupTestEnvironment(
            'mission-params@leggedrobotics.com',
            'Mission Params User',
        );

        // 1. Create a second mission for sorting/filtering tests
        await createMissionUsingPost(
            {
                name: 'another_mission_for_sorting',
                projectUUID: projectUuid,
                metadata: {},
                ignoreMissingMetadata: true,
            },
            user,
        );

        // 2. Fetch missions with sortBy=name and sortDirection=ASC
        const response1 = await fetch(
            `${DEFAULT_URL}/missions?take=10&skip=0&sortBy=name&sortDirection=ASC&projectUuid=${projectUuid}`,
            {
                method: 'GET',
                headers: getAuthHeaders(user),
            },
        );
        expect(response1.status).toBe(200);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        const json1 = await response1.json();
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        expect(json1.data.length).toBe(2);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        expect(json1.data[0].name).toBe('another_mission_for_sorting'); // 'a' comes before 't'

        // 3. Filter by missionUuids
        const response2 = await fetch(
            `${DEFAULT_URL}/missions?missionUuids=${missionUuid}&projectUuid=${projectUuid}`,
            {
                method: 'GET',
                headers: getAuthHeaders(user),
            },
        );
        expect(response2.status).toBe(200);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        const json2 = await response2.json();
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        expect(json2.data.length).toBe(1);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        expect(json2.data[0].uuid).toBe(missionUuid);

        // 4. Filter by missionPatterns
        const response3 = await fetch(
            `${DEFAULT_URL}/missions?missionPatterns=*another*&projectUuid=${projectUuid}`,
            {
                method: 'GET',
                headers: getAuthHeaders(user),
            },
        );
        expect(response3.status).toBe(200);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        const json3 = await response3.json();
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        expect(json3.data.length).toBe(1);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        expect(json3.data[0].name).toBe('another_mission_for_sorting');

        // 5. Test minimal parameter
        const response4 = await fetch(
            `${DEFAULT_URL}/missions?minimal=true&projectUuid=${projectUuid}`,
            {
                method: 'GET',
                headers: getAuthHeaders(user),
            },
        );
        expect(response4.status).toBe(200);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        const json4 = await response4.json();
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        expect(json4.data.length).toBe(2);
        // minimal returns minimal fields
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        expect(json4.data[0]).toHaveProperty('uuid');
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        expect(json4.data[0]).toHaveProperty('name');
    });

    test('should support all file query parameters (fileUuids, filePatterns, fileExtensions, topicPatterns, categoryPatterns, fileName, projectUUID, missionUUID, startDate, endDate, sort)', async () => {
        const { user, projectUuid, missionUuid } = await setupTestEnvironment(
            'file-params@leggedrobotics.com',
            'File Params User',
        );

        // Upload files
        await uploadFile(user, 'test.bag', missionUuid);
        await uploadFile(user, 'file1.bag', missionUuid);

        // Verify files are registered in DB
        const fileRepo = database.getRepository(FileEntity);
        const files = await fileRepo.find({
            where: { mission: { uuid: missionUuid } },
        });
        expect(files.length).toBe(2);

        // 1. Filter by fileUuids
        const file1 = files[0];
        const response1 = await fetch(
            `${DEFAULT_URL}/files?fileUuids=${file1.uuid}`,
            {
                method: 'GET',
                headers: getAuthHeaders(user),
            },
        );
        expect(response1.status).toBe(200);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        const json1 = await response1.json();
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        expect(json1.data.length).toBe(1);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        expect(json1.data[0].uuid).toBe(file1.uuid);

        // 2. Filter by filePatterns
        const response2 = await fetch(
            `${DEFAULT_URL}/files?filePatterns=*test*`,
            {
                method: 'GET',
                headers: getAuthHeaders(user),
            },
        );
        expect(response2.status).toBe(200);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        const json2 = await response2.json();
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        expect(json2.data.length).toBe(1);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        expect(json2.data[0].filename).toBe('test.bag');

        // 3. Filter by fileExtensions
        const response3 = await fetch(
            `${DEFAULT_URL}/files?fileExtensions=bag`,
            {
                method: 'GET',
                headers: getAuthHeaders(user),
            },
        );
        expect(response3.status).toBe(200);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        const json3 = await response3.json();
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        expect(json3.data.length).toBe(2);

        // 4. Filter by projectUUID and missionUUID
        const response4 = await fetch(
            `${DEFAULT_URL}/files?projectUUID=${projectUuid}&missionUUID=${missionUuid}`,
            {
                method: 'GET',
                headers: getAuthHeaders(user),
            },
        );
        expect(response4.status).toBe(200);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        const json4 = await response4.json();
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        expect(json4.data.length).toBe(2);

        // 5. Filter by startDate / endDate; the fixtures are sim time and
        // have no recording date, so the range applies to the upload time
        const yesterday = new Date();
        yesterday.setDate(yesterday.getDate() - 1);
        const tomorrow = new Date();
        tomorrow.setDate(tomorrow.getDate() + 1);
        const response5 = await fetch(
            `${DEFAULT_URL}/files?dateField=uploaded&startDate=${yesterday.toISOString()}&endDate=${tomorrow.toISOString()}`,
            {
                method: 'GET',
                headers: getAuthHeaders(user),
            },
        );
        expect(response5.status).toBe(200);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        const json5 = await response5.json();
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        expect(json5.data.length).toBe(2);

        // 6. Test sorting
        const response6 = await fetch(
            `${DEFAULT_URL}/files?sort=filename&sortOrder=asc`,
            {
                method: 'GET',
                headers: getAuthHeaders(user),
            },
        );
        expect(response6.status).toBe(200);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        const json6 = await response6.json();
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        expect(json6.data[0].filename).toBe('file1.bag');
    });

    test('should support file storage/upload/queue endpoints (isUploading, queue, storage)', async () => {
        const { user } = await setupTestEnvironment(
            'file-endpoints@leggedrobotics.com',
            'File Endpoints User',
        );

        // 1. GET /files/isUploading
        const responseIsUploading = await fetch(
            `${DEFAULT_URL}/files/isUploading`,
            {
                method: 'GET',
                headers: getAuthHeaders(user),
            },
        );
        expect(responseIsUploading.status).toBe(200);

        // 2. GET /files/storage
        const responseStorage = await fetch(`${DEFAULT_URL}/files/storage`, {
            method: 'GET',
            headers: getAuthHeaders(user),
        });
        expect(responseStorage.status).toBe(200);

        // 3. GET /files/queue
        const responseQueue = await fetch(
            `${DEFAULT_URL}/files/queue?startDate=2026-01-01T00:00:00.000Z&skip=0&take=10`,
            {
                method: 'GET',
                headers: getAuthHeaders(user),
            },
        );
        expect(responseQueue.status).toBe(200);
    });

    test('should support API keys query parameters (take, skip, sortBy, sortOrder)', async () => {
        const { user, missionUuid } = await setupTestEnvironment(
            'api-keys-params@leggedrobotics.com',
            'API Keys Params User',
        );

        const missionRepo = database.getRepository(MissionEntity);
        const mission = await missionRepo.findOneOrFail({
            where: { uuid: missionUuid },
        });

        // Create an API key
        const apiKeyRepo = database.getRepository(ApiKeyEntity);
        const issuedKey = issueApiKey(ApiKeyPrefix.ACTION);
        const key = apiKeyRepo.create({
            keyDigest: issuedKey.keyDigest,
            displayHint: issuedKey.displayHint,
            // eslint-disable-next-line @typescript-eslint/naming-convention
            key_type: KeyTypes.ACTION,
            mission: mission,
            rights: AccessGroupRights.READ,
            user: user,
        });
        await apiKeyRepo.save(key);

        // Query API keys
        const response = await fetch(
            `${DEFAULT_URL}/users/me/api-keys?take=20&skip=0&sortBy=createdAt&sortOrder=ASC`,
            {
                method: 'GET',
                headers: getAuthHeaders(user),
            },
        );
        expect(response.status).toBe(200);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        const json = await response.json();
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        expect(json.data.length).toBe(1);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        expect(json.data[0].uuid).toBe(key.uuid);
    });
});
