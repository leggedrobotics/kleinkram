import { FileEntity, TopicEntity, UserEntity } from '@kleinkram/backend-common';
import {
    buildFile,
    insertFile,
} from '@kleinkram/backend-common/entities/file/file-version.helpers';
import { DataType, FileType, UserRole } from '@kleinkram/shared';
import { DEFAULT_URL } from '../auth/utilities';
import {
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
    count: number;
    filenames: string[];
}

/**
 * Filters on all topics and on mission metadata keep only the files whose
 * group of joined rows matches. The total of the file list counts the same
 * files as its pages, whatever page is requested.
 */
describe('File list total with grouped filters', () => {
    setupDatabaseHooks();

    let user: UserEntity;
    let robot: string;
    let site: string;

    const list = async (
        parameters: Record<string, string>,
    ): Promise<Listing> => {
        const query = new URLSearchParams({
            take: '10',
            skip: '0',
            sort: 'filename',
            sortDirection: 'ASC',
            ...parameters,
        }).toString();
        const response = await fetch(`${DEFAULT_URL}/files?${query}`, {
            method: 'GET',
            headers: getAuthHeaders(user),
        });
        expect(response.status).toBe(200);
        const json = (await response.json()) as {
            count: number;
            data: { filename: string }[];
        };
        return {
            count: json.count,
            filenames: json.data.map((file) => file.filename),
        };
    };

    beforeEach(async () => {
        user = await getUserFromDatabase(
            await mockDatabaseUser(
                'file-list-count@kleinkram.dev',
                'File List Count User',
                UserRole.ADMIN,
            ),
        );

        const projectUuid = await createProjectUsingPost(
            {
                name: 'file_list_count_project',
                description: 'files with topics and mission metadata',
                metadataTypes: [
                    { name: 'robot', type: DataType.STRING },
                    { name: 'site', type: DataType.STRING },
                ],
            },
            user,
        );
        robot = await getProjectMetadataTypeUuid(projectUuid, 'robot', user);
        site = await getProjectMetadataTypeUuid(projectUuid, 'site', user);

        const fileRepository = database.getRepository(FileEntity);
        const topicRepository = database.getRepository(TopicEntity);

        for (const [mission, robotValue, siteValue, files] of [
            [
                'anymal_zurich',
                'anymal',
                'zurich',
                [
                    ['anymal_zurich_both.bag', ['/a', '/b']],
                    ['anymal_zurich_a.bag', ['/a']],
                ],
            ],
            [
                'anymal_bern',
                'anymal',
                'bern',
                [['anymal_bern_both.bag', ['/a', '/b']]],
            ],
            [
                'spot_zurich',
                'spot',
                'zurich',
                [['spot_zurich_both.bag', ['/a', '/b']]],
            ],
        ] as const) {
            const missionUuid = await createMissionUsingPost(
                {
                    name: mission,
                    projectUUID: projectUuid,
                    metadata: { [robot]: robotValue, [site]: siteValue },
                },
                user,
            );
            for (const [filename, topics] of files) {
                const file = await insertFile(
                    fileRepository.manager,
                    buildFile({
                        filename,
                        mission: { uuid: missionUuid },
                        creator: { uuid: user.uuid },
                        date: new Date(),
                        type: FileType.BAG,
                        size: 100,
                    }),
                );
                for (const name of topics) {
                    await topicRepository.save(
                        topicRepository.create({
                            name,
                            type: 'std_msgs/String',
                            fileVersionUuid:
                                file.activeVersionUuid ?? undefined,
                            nrMessages: 10n,
                            frequency: 1,
                            messageEncoding: 'none',
                        }),
                    );
                }
            }
        }
    });

    test('should count only the files with all topics', async () => {
        expect(await list({ topics: '/a,/b', matchAllTopics: 'true' })).toEqual(
            {
                count: 3,
                filenames: [
                    'anymal_bern_both.bag',
                    'anymal_zurich_both.bag',
                    'spot_zurich_both.bag',
                ],
            },
        );
    });

    test('if a page holds fewer files than the total, should still count all files with all topics', async () => {
        expect(
            await list({ topics: '/a,/b', matchAllTopics: 'true', take: '1' }),
        ).toEqual({ count: 3, filenames: ['anymal_bern_both.bag'] });
    });

    test('should count only the files whose mission matches every metadata field', async () => {
        expect(
            await list({
                metadataByTypeUuid: JSON.stringify({
                    [robot]: 'anymal',
                    [site]: 'zurich',
                }),
            }),
        ).toEqual({
            count: 2,
            filenames: ['anymal_zurich_a.bag', 'anymal_zurich_both.bag'],
        });
    });

    test('should combine all topics with a metadata filter', async () => {
        expect(
            await list({
                topics: '/a,/b',
                matchAllTopics: 'true',
                metadataByTypeUuid: JSON.stringify({
                    [robot]: 'anymal',
                    [site]: 'zurich',
                }),
            }),
        ).toEqual({ count: 1, filenames: ['anymal_zurich_both.bag'] });
    });
});
