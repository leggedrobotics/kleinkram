import {
    AccessGroupEntity,
    FileEntity,
    GroupMembershipEntity,
    MissionAccessEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import {
    buildFile,
    insertFile,
} from '@kleinkram/backend-common/entities/file/file-version.helpers';
import {
    AccessGroupRights,
    AccessGroupType,
    FileType,
} from '@kleinkram/shared';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../auth/utilities';
import {
    createMissionUsingPost,
    createProjectUsingPost,
    getAuthHeaders,
} from '../utils/api-calls';
import { database } from '../utils/database-utilities';
import { setupDatabaseHooks } from '../utils/test-helpers';

const PROJECT_NAME = 'shared_mission_project';

/**
 * A project with two missions of one file each, owned by an internal user,
 * and an external reader whose only right is a READ grant on the first
 * mission. External users get no rights from the default access config.
 */
const setup = async (): Promise<{
    reader: UserEntity;
    projectUuid: string;
    sharedFileUuid: string;
}> => {
    const { user: owner } = await generateAndFetchDatabaseUser(
        'internal',
        'user',
    );
    const { user: reader } = await generateAndFetchDatabaseUser(
        'external',
        'user',
    );

    const projectUuid = await createProjectUsingPost(
        {
            name: PROJECT_NAME,
            description: 'one mission shared with an external reader',
            metadataTypes: [],
        },
        owner,
    );
    const fileUuids: string[] = [];
    for (const name of ['shared_mission', 'private_mission']) {
        const missionUuid = await createMissionUsingPost(
            {
                name,
                projectUUID: projectUuid,
                metadata: {},
                ignoreMissingMetadata: true,
            },
            owner,
        );
        const file = await insertFile(
            database.getRepository(FileEntity).manager,
            buildFile({
                filename: `${name}.bag`,
                mission: { uuid: missionUuid },
                creator: { uuid: owner.uuid },
                date: new Date(),
                type: FileType.BAG,
                size: 100,
            }),
        );
        fileUuids.push(file.uuid);

        if (name === 'shared_mission') {
            const group = await database.getRepository(AccessGroupEntity).save({
                name: `mission_readers_${crypto.randomUUID()}`,
                type: AccessGroupType.CUSTOM,
            });
            await database.getRepository(GroupMembershipEntity).save({
                accessGroup: { uuid: group.uuid },
                user: { uuid: reader.uuid },
            });
            await database.getRepository(MissionAccessEntity).save({
                rights: AccessGroupRights.READ,
                accessGroup: { uuid: group.uuid },
                mission: { uuid: missionUuid },
            });
        }
    }

    return { reader, projectUuid, sharedFileUuid: fileUuids[0] ?? '' };
};

const listFiles = (user: UserEntity, query: string): Promise<Response> =>
    fetch(`${DEFAULT_URL}/files?take=100&skip=0&${query}`, {
        headers: getAuthHeaders(user),
    });

const fileUuids = async (response: Response): Promise<string[]> => {
    const json = (await response.json()) as { data: { uuid: string }[] };
    return json.data.map((file) => file.uuid);
};

describe('File List of a Project With a Shared Mission', () => {
    setupDatabaseHooks();

    test('if only a mission is shared, filtering by the project UUID should list the files of that mission', async () => {
        const { reader, projectUuid, sharedFileUuid } = await setup();

        const response = await listFiles(reader, `projectUuids=${projectUuid}`);

        expect(response.status).toBe(200);
        expect(await fileUuids(response)).toEqual([sharedFileUuid]);
    });

    test('if only a mission is shared, filtering by the project name should list the files of that mission', async () => {
        const { reader, sharedFileUuid } = await setup();

        const response = await listFiles(
            reader,
            `projectPatterns=${PROJECT_NAME}`,
        );

        expect(response.status).toBe(200);
        expect(await fileUuids(response)).toEqual([sharedFileUuid]);
    });

    test('if nothing of the project is shared, filtering by the project UUID should answer 404', async () => {
        const { projectUuid } = await setup();
        const { user: stranger } = await generateAndFetchDatabaseUser(
            'external',
            'user',
        );

        const response = await listFiles(
            stranger,
            `projectUuids=${projectUuid}`,
        );

        expect(response.status).toBe(404);
    });

    test('if nothing of the project is shared, filtering by the project name should answer 404', async () => {
        await setup();
        const { user: stranger } = await generateAndFetchDatabaseUser(
            'external',
            'user',
        );

        const response = await listFiles(
            stranger,
            `projectPatterns=${PROJECT_NAME}`,
        );

        expect(response.status).toBe(404);
    });
});
