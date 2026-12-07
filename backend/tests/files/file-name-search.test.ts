import { FileEntity, UserEntity } from '@kleinkram/backend-common';
import {
    buildFile,
    insertFile,
} from '@kleinkram/backend-common/entities/file/file-version.helpers';
import { FileType } from '@kleinkram/shared';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../auth/utilities';
import {
    createMissionUsingPost,
    createProjectUsingPost,
    getAuthHeaders,
} from '../utils/api-calls';
import { database } from '../utils/database-utilities';
import { setupDatabaseHooks } from '../utils/test-helpers';

describe('File Name Search', () => {
    setupDatabaseHooks();

    let admin: UserEntity;
    let missionUuid: string;

    const createFile = async (filename: string) =>
        insertFile(
            database.getRepository(FileEntity).manager,
            buildFile({
                filename,
                mission: { uuid: missionUuid },
                creator: { uuid: admin.uuid },
                date: new Date(),
                type: FileType.BAG,
                size: 1,
            }),
        );

    const searchFilenames = async (fileName: string): Promise<string[]> => {
        const parameters = new URLSearchParams({
            missionUUID: missionUuid,
            fileName,
        });
        const response = await fetch(`${DEFAULT_URL}/files?${parameters}`, {
            headers: getAuthHeaders(admin),
        });
        expect(response.status).toBe(200);
        const body = (await response.json()) as {
            data: { filename: string }[];
        };
        return body.data.map((file) => file.filename);
    };

    beforeEach(async () => {
        const adminData = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        );
        admin = adminData.user;
        const projectUuid = await createProjectUsingPost(
            {
                name: 'file_name_search_project',
                description: 'file name search test',
                requiredMetadataTypes: [],
            },
            admin,
        );
        missionUuid = await createMissionUsingPost(
            {
                name: 'file_name_search_mission',
                projectUUID: projectUuid,
                metadata: {},
                ignoreMissingMetadata: true,
            },
            admin,
        );
        await createFile('run_1.bag');
        await createFile('run-1.bag');
        await createFile('run%1.bag');
    });

    test('if the name contains an underscore, should match only an underscore', async () => {
        expect(await searchFilenames('run_')).toEqual(['run_1.bag']);
    });

    test('if the name contains a percent sign, should match only a percent sign', async () => {
        expect(await searchFilenames('run%')).toEqual(['run%1.bag']);
    });
});
