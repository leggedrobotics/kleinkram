import { FileEntity, UserEntity } from '@kleinkram/backend-common';
import {
    buildFile,
    insertFile,
} from '@kleinkram/backend-common/entities/file/file-version.helpers';
import { DataType, FileType, UserRole } from '@kleinkram/shared';
import { DEFAULT_URL } from '../auth/utilities';
import {
    createMetadataTypeUsingPost,
    createMissionUsingPost,
    createProjectUsingPost,
    getAuthHeaders,
    getProjectMetadataTypeUuid,
} from '../utils/api-calls';
import {
    database,
    getUserFromDatabase,
    mockDatabaseUser,
} from '../utils/database-utilities';
import { setupDatabaseHooks } from '../utils/test-helpers';

interface Listing {
    data: { name?: string; filename?: string }[];
}

const createTestFile = async (
    filename: string,
    missionUuid: string,
    creator: UserEntity,
): Promise<FileEntity> => {
    const fileRepository = database.getRepository(FileEntity);
    return insertFile(
        fileRepository.manager,
        buildFile({
            filename,
            mission: { uuid: missionUuid },
            creator: { uuid: creator.uuid },
            date: new Date(),
            type: FileType.BAG,
            size: 1024,
        }),
    );
};

const list = async (
    user: UserEntity,
    path: string,
    parameters: Record<string, string>,
): Promise<string[]> => {
    const query = new URLSearchParams(parameters).toString();
    const response = await fetch(`${DEFAULT_URL}/${path}?${query}`, {
        method: 'GET',
        headers: getAuthHeaders(user),
    });
    expect(response.status).toBe(200);
    const listing = (await response.json()) as Listing;
    return listing.data.map((entry) => entry.filename ?? entry.name ?? '');
};

/**
 * Files and missions can be filtered by the metadata of their mission, either
 * by metadata type uuid (`metadataByTypeUuid`, deprecated alias `tags`) or by
 * metadata type name (`metadata`).
 */
describe('Filtering by mission metadata', () => {
    setupDatabaseHooks();

    let user: UserEntity;
    let metadataTypeUuid: string;

    beforeEach(async () => {
        user = await getUserFromDatabase(
            await mockDatabaseUser(
                'metadata-filter@kleinkram.dev',
                'Metadata Filter User',
                UserRole.ADMIN,
            ),
        );

        const projectUuid = await createProjectUsingPost(
            { name: 'metadata_filter_project', description: 'desc' },
            user,
        );

        metadataTypeUuid = await createMetadataTypeUsingPost(
            { type: DataType.STRING, name: 'robot' },
            user,
            projectUuid,
        );

        for (const robot of ['anymal', 'spot']) {
            const missionUuid = await createMissionUsingPost(
                {
                    name: `mission_${robot}`,
                    projectUUID: projectUuid,
                    metadata: { [metadataTypeUuid]: robot },
                },
                user,
            );
            await createTestFile(`file_${robot}.bag`, missionUuid, user);
        }
    });

    test('files can be filtered by metadata type uuid', async () => {
        expect(
            await list(user, 'files', {
                metadataByTypeUuid: JSON.stringify({
                    [metadataTypeUuid]: 'anymal',
                }),
            }),
        ).toEqual(['file_anymal.bag']);
    });

    test('files can be filtered with the deprecated tags alias', async () => {
        expect(
            await list(user, 'files', {
                tags: JSON.stringify({ [metadataTypeUuid]: 'spot' }),
            }),
        ).toEqual(['file_spot.bag']);
    });

    test('metadataByTypeUuid wins over the deprecated tags alias', async () => {
        expect(
            await list(user, 'files', {
                metadataByTypeUuid: JSON.stringify({
                    [metadataTypeUuid]: 'anymal',
                }),
                tags: JSON.stringify({ [metadataTypeUuid]: 'spot' }),
            }),
        ).toEqual(['file_anymal.bag']);
    });

    test('files can be filtered by metadata type name', async () => {
        expect(
            await list(user, 'files', { 'metadata[robot]': 'spot' }),
        ).toEqual(['file_spot.bag']);
    });

    test('missions can be filtered by metadata type name', async () => {
        expect(
            await list(user, 'missions', { 'metadata[robot]': 'anymal' }),
        ).toEqual(['mission_anymal']);
    });
});

/**
 * Metadata fields belong to one project, so `robot` can be a STRING in one
 * project and a NUMBER in another. A search by name matches the fields of
 * every readable project, ignoring case, and skips the fields that can't
 * hold the searched value.
 */
describe('Cross-project metadata search', () => {
    setupDatabaseHooks();

    let user: UserEntity;
    let textRobot: string;
    let numberRobot: string;
    let numberSpeed: string;

    beforeEach(async () => {
        user = await getUserFromDatabase(
            await mockDatabaseUser(
                'metadata-search@kleinkram.dev',
                'Metadata Search User',
                UserRole.ADMIN,
            ),
        );

        const textProject = await createProjectUsingPost(
            {
                name: 'text_robots',
                description: 'robot is a STRING here',
                metadataTypes: [{ name: 'robot', type: DataType.STRING }],
            },
            user,
        );
        const numberProject = await createProjectUsingPost(
            {
                name: 'number_robots',
                description: 'Robot is a NUMBER here',
                metadataTypes: [
                    { name: 'Robot', type: DataType.NUMBER },
                    { name: 'speed', type: DataType.NUMBER },
                ],
            },
            user,
        );
        textRobot = await getProjectMetadataTypeUuid(
            textProject,
            'robot',
            user,
        );
        numberRobot = await getProjectMetadataTypeUuid(
            numberProject,
            'robot',
            user,
        );

        numberSpeed = await getProjectMetadataTypeUuid(
            numberProject,
            'speed',
            user,
        );

        for (const [name, projectUuid, typeUuid, value] of [
            ['text_anymal', textProject, textRobot, 'ANYmal-D'],
            ['text_123', textProject, textRobot, '123'],
            ['number_123', numberProject, numberRobot, '123'],
            ['number_7', numberProject, numberRobot, '7'],
        ] as const) {
            const missionUuid = await createMissionUsingPost(
                {
                    name,
                    projectUUID: projectUuid,
                    metadata: { [typeUuid]: value },
                    ignoreMissingMetadata: true,
                },
                user,
            );
            await createTestFile(`${name}.bag`, missionUuid, user);
        }
    });

    test('should match a number in every project that has the name', async () => {
        const files = await list(user, 'files', { 'metadata[robot]': '123' });
        expect(files).toHaveLength(2);
        expect(files).toEqual(
            expect.arrayContaining(['number_123.bag', 'text_123.bag']),
        );
    });

    test('should skip the projects whose field cannot hold the value', async () => {
        expect(
            await list(user, 'missions', { 'metadata[ROBOT]': 'ANYmal-D' }),
        ).toEqual(['text_anymal']);
    });

    // the web search sends the uuid of every field with the name
    test('should skip the fields of a search by uuid that cannot hold the value', async () => {
        expect(
            await list(user, 'files', {
                metadataByTypeUuid: JSON.stringify({
                    [textRobot]: 'ANYmal-D',
                    [numberRobot]: 'ANYmal-D',
                }),
            }),
        ).toEqual(['text_anymal.bag']);
    });

    test('should return 400 if no field of a search by uuid can hold the value', async () => {
        const query = new URLSearchParams({
            metadataByTypeUuid: JSON.stringify({ [numberSpeed]: 'abc' }),
        }).toString();
        const response = await fetch(`${DEFAULT_URL}/files?${query}`, {
            headers: getAuthHeaders(user),
        });
        expect(response.status).toBe(400);
    });
});
