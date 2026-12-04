import {
    AccessGroupEntity,
    FileEntity,
    GroupMembershipEntity,
    MissionAccessEntity,
    TopicEntity,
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
import {
    createMissionUsingPost,
    createProjectUsingPost,
    getAuthHeaders,
} from '../../utils/api-calls';
import { database } from '../../utils/database-utilities';
import { setupDatabaseHooks } from '../../utils/test-helpers';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../utilities';

const DAY = 24 * 60 * 60 * 1000;

const TOPIC_NAME = '/granted/odom';
const TOPIC_TYPE = 'granted_msgs/Odometry';

const get = (user: UserEntity, path: string): Promise<Response> =>
    fetch(`${DEFAULT_URL}${path}`, { headers: getAuthHeaders(user) });

const status = async (user: UserEntity, path: string): Promise<number> => {
    const response = await get(user, path);
    return response.status;
};

const listUuids = async (user: UserEntity, path: string): Promise<string[]> => {
    const response = await get(user, path);
    expect(response.status).toBe(200);
    const json = (await response.json()) as { data: { uuid: string }[] };
    return json.data.map((entry) => entry.uuid);
};

const listValues = async (
    user: UserEntity,
    path: '/topics/names' | '/topics/types',
): Promise<string[]> => {
    const response = await get(user, path);
    expect(response.status).toBe(200);
    const json = (await response.json()) as { data: string[] };
    return json.data;
};

/**
 * A mission with one file and one topic, owned by an internal user, and an
 * external reader whose only right on it is a READ mission grant to a custom
 * group. External users get no rights from the default access config, so the
 * grant is the reader's only way in.
 */
const setup = async (): Promise<{
    reader: UserEntity;
    missionUuid: string;
    fileUuid: string;
    membership: GroupMembershipEntity;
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
            name: 'membership_expiry_project',
            description: 'mission grant through an expiring membership',
            metadataTypes: [],
        },
        owner,
    );
    const missionUuid = await createMissionUsingPost(
        {
            name: 'membership_expiry_mission',
            projectUUID: projectUuid,
            metadata: {},
            ignoreMissingMetadata: true,
        },
        owner,
    );

    const file = await insertFile(
        database.getRepository(FileEntity).manager,
        buildFile({
            filename: 'granted.bag',
            mission: { uuid: missionUuid },
            creator: { uuid: owner.uuid },
            date: new Date(),
            type: FileType.BAG,
            size: 100,
        }),
    );
    const topicRepository = database.getRepository(TopicEntity);
    await topicRepository.save(
        topicRepository.create({
            name: TOPIC_NAME,
            type: TOPIC_TYPE,
            fileVersionUuid: file.activeVersionUuid ?? undefined,
            nrMessages: 10n,
            frequency: 1,
            messageEncoding: 'none',
        }),
    );

    const group = await database.getRepository(AccessGroupEntity).save({
        name: `mission_readers_${crypto.randomUUID()}`,
        type: AccessGroupType.CUSTOM,
    });
    const membership = await database
        .getRepository(GroupMembershipEntity)
        .save({
            accessGroup: { uuid: group.uuid },
            user: { uuid: reader.uuid },
            expirationDate: new Date(Date.now() + DAY),
        });
    await database.getRepository(MissionAccessEntity).save({
        rights: AccessGroupRights.READ,
        accessGroup: { uuid: group.uuid },
        mission: { uuid: missionUuid },
    });

    return { reader, missionUuid, fileUuid: file.uuid, membership };
};

/** Moves the end of the membership into the past, as if time had passed */
const expire = async (membership: GroupMembershipEntity): Promise<void> => {
    await database
        .getRepository(GroupMembershipEntity)
        .update(membership.uuid, {
            expirationDate: new Date(Date.now() - DAY),
        });
};

/**
 * A membership past its `expirationDate` gives none of the group's rights,
 * also not the rights granted on single missions. Expired memberships stay in
 * the table until the queue consumer deletes them, so every read has to
 * ignore them.
 */
describe('Mission Access Through an Expired Membership', () => {
    setupDatabaseHooks();

    test('should give access to the mission while the membership lasts', async () => {
        const { reader, missionUuid, fileUuid } = await setup();

        expect(await status(reader, `/missions/${missionUuid}`)).toBe(200);
        expect(await listUuids(reader, '/missions?take=100&skip=0')).toContain(
            missionUuid,
        );
        expect(await listUuids(reader, '/files?take=100&skip=0')).toContain(
            fileUuid,
        );
        expect(await listValues(reader, '/topics/names')).toContain(TOPIC_NAME);
        expect(await listValues(reader, '/topics/types')).toContain(TOPIC_TYPE);
    });

    test('should return 403 for the mission after the membership expired', async () => {
        const { reader, missionUuid, membership } = await setup();

        await expire(membership);

        expect(await status(reader, `/missions/${missionUuid}`)).toBe(403);
    });

    test('should drop the mission from the mission list after the membership expired', async () => {
        const { reader, missionUuid, membership } = await setup();

        await expire(membership);

        expect(
            await listUuids(reader, '/missions?take=100&skip=0'),
        ).not.toContain(missionUuid);
    });

    test('should drop the files of the mission from the file list after the membership expired', async () => {
        const { reader, fileUuid, membership } = await setup();

        await expire(membership);

        expect(await listUuids(reader, '/files?take=100&skip=0')).not.toContain(
            fileUuid,
        );
    });

    test('should drop the topics of the mission from the topic filter values after the membership expired', async () => {
        const { reader, membership } = await setup();

        await expire(membership);

        expect(await listValues(reader, '/topics/names')).not.toContain(
            TOPIC_NAME,
        );
        expect(await listValues(reader, '/topics/types')).not.toContain(
            TOPIC_TYPE,
        );
    });
});
