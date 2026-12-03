import { FileEntity, TopicEntity } from '@kleinkram/backend-common';
import {
    buildFile,
    insertFile,
} from '@kleinkram/backend-common/entities/file/file-version.helpers';
import { FileType, UserRole } from '@kleinkram/shared';
import { DEFAULT_URL } from '../auth/utilities';
import {
    createMissionUsingPost,
    createProjectUsingPost,
    getAuthHeaders,
} from '../utils/api-calls';
import {
    database,
    getUserFromDatabase,
    mockDatabaseUser,
} from '../utils/database-utilities';
import { setupDatabaseHooks } from '../utils/test-helpers';

const setup = async () => {
    const userUuid = await mockDatabaseUser(
        'file-list-topics@kleinkram.dev',
        'File List Topics User',
        UserRole.ADMIN,
    );
    const user = await getUserFromDatabase(userUuid);
    const projectUuid = await createProjectUsingPost(
        {
            name: 'file_list_topics_project',
            description: 'files with and without topics',
            metadataTypes: [],
        },
        user,
    );
    const missionUuid = await createMissionUsingPost(
        {
            name: 'file_list_topics_mission',
            projectUUID: projectUuid,
            metadata: {},
            ignoreMissingMetadata: true,
        },
        user,
    );

    const fileRepository = database.getRepository(FileEntity);
    const [withTopics, withoutTopics] = [
        await insertFile(
            fileRepository.manager,
            buildFile({
                filename: 'with_topics.bag',
                mission: { uuid: missionUuid },
                creator: { uuid: user.uuid },
                date: new Date(),
                type: FileType.BAG,
                size: 100,
            }),
        ),
        await insertFile(
            fileRepository.manager,
            buildFile({
                filename: 'without_topics.bag',
                mission: { uuid: missionUuid },
                creator: { uuid: user.uuid },
                date: new Date(),
                type: FileType.BAG,
                size: 100,
            }),
        ),
    ];

    // two topics share a type, so names and types have different counts
    const topicRepository = database.getRepository(TopicEntity);
    for (const [name, type] of [
        ['/camera/image', 'sensor_msgs/Image'],
        ['/camera/depth', 'sensor_msgs/Image'],
        ['/odom', 'nav_msgs/Odometry'],
    ]) {
        await topicRepository.save(
            topicRepository.create({
                name,
                type,
                fileVersionUuid: withTopics.activeVersionUuid ?? undefined,
                nrMessages: 10n,
                frequency: 1,
                messageEncoding: 'none',
            }),
        );
    }

    return { user, missionUuid, withTopics, withoutTopics };
};

/**
 * The file list only joins the topics when a topic filter needs them, and the
 * topic name and type lists count distinct values, not topic rows.
 */
describe('File list topics', () => {
    setupDatabaseHooks();

    test('should list every file once, with and without topic filters', async () => {
        const { user, missionUuid, withTopics, withoutTopics } = await setup();

        const listFiles = async (
            filter: string,
        ): Promise<{ count: number; uuids: string[] }> => {
            const response = await fetch(
                `${DEFAULT_URL}/files?missionUuids=${missionUuid}&take=10&skip=0&sort=filename&sortDirection=ASC${filter}`,
                { method: 'GET', headers: getAuthHeaders(user) },
            );
            expect(response.status).toBe(200);
            const json = (await response.json()) as {
                count: number;
                data: { uuid: string }[];
            };
            return {
                count: json.count,
                // the order does not matter here (and depends on the collation)
                // eslint-disable-next-line unicorn/no-array-sort
                uuids: json.data.map((file) => file.uuid).sort(),
            };
        };

        expect(await listFiles('')).toEqual({
            count: 2,
            // eslint-disable-next-line unicorn/no-array-sort
            uuids: [withTopics.uuid, withoutTopics.uuid].sort(),
        });
        expect(await listFiles('&topics=/odom&matchAllTopics=false')).toEqual({
            count: 1,
            uuids: [withTopics.uuid],
        });
        expect(
            await listFiles(
                '&topics=/camera/image,/camera/depth&matchAllTopics=true',
            ),
        ).toEqual({ count: 1, uuids: [withTopics.uuid] });
        expect(await listFiles('&messageDatatypes=nav_msgs/Odometry')).toEqual({
            count: 1,
            uuids: [withTopics.uuid],
        });
        expect(await listFiles('&topicPatterns=/camera/*')).toEqual({
            count: 1,
            uuids: [withTopics.uuid],
        });
    });

    test('should count distinct topic names and types', async () => {
        const { user, missionUuid } = await setup();

        // a second file version with /odom: names and types repeat across files
        const otherFile = await insertFile(
            database.getRepository(FileEntity).manager,
            buildFile({
                filename: 'other_topics.bag',
                mission: { uuid: missionUuid },
                creator: { uuid: user.uuid },
                date: new Date(),
                type: FileType.BAG,
                size: 100,
            }),
        );
        const topicRepository = database.getRepository(TopicEntity);
        await topicRepository.save(
            topicRepository.create({
                name: '/odom',
                type: 'nav_msgs/Odometry',
                fileVersionUuid: otherFile.activeVersionUuid ?? undefined,
                nrMessages: 10n,
                frequency: 1,
                messageEncoding: 'none',
            }),
        );

        for (const [path, expected] of [
            ['names', ['/camera/depth', '/camera/image', '/odom']],
            ['types', ['nav_msgs/Odometry', 'sensor_msgs/Image']],
        ] as const) {
            const response = await fetch(`${DEFAULT_URL}/topics/${path}`, {
                method: 'GET',
                headers: getAuthHeaders(user),
            });
            expect(response.status).toBe(200);
            const json = (await response.json()) as {
                count: number;
                data: string[];
            };
            expect(json.data).toEqual(expected);
            expect(json.count).toBe(expected.length);
        }
    });
});
