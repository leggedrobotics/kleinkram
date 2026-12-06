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

const BAG_TOPICS = ['/bag/a', '/bag/b', '/bag/c', '/bag/d'];
const MCAP_TOPICS = ['/mcap/a', '/mcap/b', '/mcap/c'];

const setup = async () => {
    const userUuid = await mockDatabaseUser(
        'file-detail-topics@kleinkram.dev',
        'File Detail Topics User',
        UserRole.ADMIN,
    );
    const user = await getUserFromDatabase(userUuid);
    const projectUuid = await createProjectUsingPost(
        {
            name: 'file_detail_topics_project',
            description: 'a bag and the mcap converted from it',
            metadataTypes: [],
        },
        user,
    );
    const missionUuid = await createMissionUsingPost(
        {
            name: 'file_detail_topics_mission',
            projectUUID: projectUuid,
            metadata: {},
            ignoreMissingMetadata: true,
        },
        user,
    );

    const fileRepository = database.getRepository(FileEntity);
    const insert = (filename: string, type: FileType) =>
        insertFile(
            fileRepository.manager,
            buildFile({
                filename,
                mission: { uuid: missionUuid },
                creator: { uuid: user.uuid },
                date: new Date(),
                type,
                size: 100,
            }),
        );
    const bag = await insert('recording.bag', FileType.BAG);
    const mcap = await insert('recording.mcap', FileType.MCAP);

    // the mcap is converted from the bag
    await fileRepository.update(mcap.uuid, { parent: { uuid: bag.uuid } });

    return { user, bag, mcap };
};

/** Bag and mcap pairs also point back from the bag to the mcap. */
const linkBack = async (bag: FileEntity, mcap: FileEntity): Promise<void> => {
    await database
        .getRepository(FileEntity)
        .update(bag.uuid, { parent: { uuid: mcap.uuid } });
};

const addTopics = async (file: FileEntity, names: string[]): Promise<void> => {
    const topicRepository = database.getRepository(TopicEntity);
    await topicRepository.save(
        names.map((name) =>
            topicRepository.create({
                name,
                type: 'std_msgs/String',
                fileVersionUuid: file.activeVersionUuid ?? undefined,
                nrMessages: 10n,
                frequency: 1,
                messageEncoding: 'none',
            }),
        ),
    );
};

const getTopicNames = async (
    user: Awaited<ReturnType<typeof setup>>['user'],
    file: FileEntity,
): Promise<string[]> => {
    const response = await fetch(`${DEFAULT_URL}/files/${file.uuid}`, {
        method: 'GET',
        headers: getAuthHeaders(user),
    });
    expect(response.status).toBe(200);
    const json = (await response.json()) as { topics: { name: string }[] };
    // the order of the topics is not defined
    // eslint-disable-next-line unicorn/no-array-sort
    return json.topics.map((topic) => topic.name).sort();
};

/**
 * The file details show the file's own topics, and those of a derived file or
 * of the parent when the file has none.
 */
describe('File Detail Topics', () => {
    setupDatabaseHooks();

    test('should return the own topics of a file once each', async () => {
        const { user, bag, mcap } = await setup();
        await linkBack(bag, mcap);
        await addTopics(bag, BAG_TOPICS);
        await addTopics(mcap, MCAP_TOPICS);

        expect(await getTopicNames(user, bag)).toEqual(BAG_TOPICS);
        expect(await getTopicNames(user, mcap)).toEqual(MCAP_TOPICS);
    });

    test('should fall back to the topics of a derived file', async () => {
        const { user, bag, mcap } = await setup();
        await addTopics(mcap, MCAP_TOPICS);

        expect(await getTopicNames(user, bag)).toEqual(MCAP_TOPICS);
    });

    test('should fall back to the topics of the parent', async () => {
        const { user, bag, mcap } = await setup();
        await addTopics(bag, BAG_TOPICS);

        expect(await getTopicNames(user, mcap)).toEqual(BAG_TOPICS);
    });
});
