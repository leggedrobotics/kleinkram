import {
    AccessGroupEntity,
    FileEntity,
    GroupMembershipEntity,
    MissionAccessEntity,
    MissionEntity,
    ProjectAccessEntity,
    ProjectEntity,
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
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../auth/utilities';
import {
    createMissionUsingPost,
    createProjectUsingPost,
    getAuthHeaders,
} from '../utils/api-calls';
import { database } from '../utils/database-utilities';
import { setupDatabaseHooks } from '../utils/test-helpers';

const DAY = 24 * 60 * 60 * 1000;

let projectCounter = 0;

const createMission = async (
    owner: UserEntity,
): Promise<{ projectUuid: string; missionUuid: string }> => {
    projectCounter += 1;
    const projectUuid = await createProjectUsingPost(
        {
            name: `topic_values_project_${String(projectCounter)}`,
            description: 'topic filter values',
            metadataTypes: [],
        },
        owner,
    );
    const missionUuid = await createMissionUsingPost(
        {
            name: `topic_values_mission_${String(projectCounter)}`,
            projectUUID: projectUuid,
            metadata: {},
            ignoreMissingMetadata: true,
        },
        owner,
    );
    return { projectUuid, missionUuid };
};

/** A file in the mission with one topic per `[name, type]` pair */
const addFile = async (
    owner: UserEntity,
    missionUuid: string,
    topics: [string, string][],
): Promise<FileEntity> => {
    const file = await insertFile(
        database.getRepository(FileEntity).manager,
        buildFile({
            filename: `${crypto.randomUUID()}.bag`,
            mission: { uuid: missionUuid },
            creator: { uuid: owner.uuid },
            date: new Date(),
            type: FileType.BAG,
            size: 100,
        }),
    );
    const topicRepository = database.getRepository(TopicEntity);
    for (const [name, type] of topics) {
        await topicRepository.save(
            topicRepository.create({
                name,
                type,
                fileVersionUuid: file.activeVersionUuid ?? undefined,
                nrMessages: 10n,
                frequency: 1,
                messageEncoding: 'none',
            }),
        );
    }
    return file;
};

const personalGroup = (user: UserEntity): Promise<AccessGroupEntity> =>
    database.getRepository(AccessGroupEntity).findOneOrFail({
        where: { name: user.name, type: AccessGroupType.PRIMARY },
    });

const grantProject = async (
    user: UserEntity,
    projectUuid: string,
): Promise<void> => {
    const group = await personalGroup(user);
    await database.getRepository(ProjectAccessEntity).save({
        rights: AccessGroupRights.READ,
        accessGroup: { uuid: group.uuid },
        project: { uuid: projectUuid },
    });
};

const grantMission = async (
    user: UserEntity,
    missionUuid: string,
): Promise<void> => {
    const group = await personalGroup(user);
    await database.getRepository(MissionAccessEntity).save({
        rights: AccessGroupRights.READ,
        accessGroup: { uuid: group.uuid },
        mission: { uuid: missionUuid },
    });
};

/** Gives `user` READ on the project through a group membership that ended */
const grantProjectThroughExpiredMembership = async (
    user: UserEntity,
    projectUuid: string,
): Promise<void> => {
    const group = await database.getRepository(AccessGroupEntity).save({
        name: `expired_${crypto.randomUUID()}`,
        type: AccessGroupType.CUSTOM,
    });
    await database.getRepository(GroupMembershipEntity).save({
        accessGroup: { uuid: group.uuid },
        user: { uuid: user.uuid },
        expirationDate: new Date(Date.now() - DAY),
    });
    await database.getRepository(ProjectAccessEntity).save({
        rights: AccessGroupRights.READ,
        accessGroup: { uuid: group.uuid },
        project: { uuid: projectUuid },
    });
};

const getValues = async (
    user: UserEntity,
    path: 'names' | 'types',
): Promise<string[]> => {
    const response = await fetch(`${DEFAULT_URL}/topics/${path}`, {
        method: 'GET',
        headers: getAuthHeaders(user),
    });
    expect(response.status).toBe(200);
    const json = (await response.json()) as {
        count: number;
        data: string[];
    };
    expect(json.count).toBe(json.data.length);
    return json.data;
};

const sorted = (values: string[]): string[] =>
    // eslint-disable-next-line unicorn/no-array-sort
    [...values].sort();

/**
 * The topic name and type lists offered as file filters contain only values
 * from missions the user can read, and skip deleted files, missions and
 * projects.
 */
describe('Topic Filter Values', () => {
    setupDatabaseHooks();

    test('should list only the topics of missions the user can access', async () => {
        const { user: owner } = await generateAndFetchDatabaseUser(
            'internal',
            'user',
        );
        const { user: admin } = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        );
        const { user: reader } = await generateAndFetchDatabaseUser(
            'external',
            'user',
        );
        const { user: stranger } = await generateAndFetchDatabaseUser(
            'external',
            'user',
        );

        const granted = await createMission(owner);
        const missionOnly = await createMission(owner);
        const expired = await createMission(owner);
        const hidden = await createMission(owner);

        // two files repeat a name and a type: values are listed once
        await addFile(owner, granted.missionUuid, [
            ['/odom', 'nav_msgs/Odometry'],
            ['/camera/image', 'sensor_msgs/Image'],
        ]);
        await addFile(owner, granted.missionUuid, [
            ['/odom', 'nav_msgs/Odometry'],
            ['/camera/depth', 'sensor_msgs/Image'],
        ]);
        // a second mission in the granted project
        const secondMissionUuid = await createMissionUsingPost(
            {
                name: 'topic_values_second_mission',
                projectUUID: granted.projectUuid,
                metadata: {},
                ignoreMissingMetadata: true,
            },
            owner,
        );
        await addFile(owner, secondMissionUuid, [['/imu', 'sensor_msgs/Imu']]);
        await addFile(owner, missionOnly.missionUuid, [
            ['/gps', 'sensor_msgs/NavSatFix'],
        ]);
        await addFile(owner, expired.missionUuid, [
            ['/expired', 'expired_msgs/Expired'],
        ]);
        await addFile(owner, hidden.missionUuid, [
            ['/hidden', 'hidden_msgs/Hidden'],
        ]);

        await grantProject(reader, granted.projectUuid);
        await grantMission(reader, missionOnly.missionUuid);
        await grantProjectThroughExpiredMembership(reader, expired.projectUuid);

        expect(await getValues(reader, 'names')).toEqual(
            sorted(['/odom', '/camera/image', '/camera/depth', '/imu', '/gps']),
        );
        expect(await getValues(reader, 'types')).toEqual(
            sorted([
                'nav_msgs/Odometry',
                'sensor_msgs/Image',
                'sensor_msgs/Imu',
                'sensor_msgs/NavSatFix',
            ]),
        );

        expect(await getValues(stranger, 'names')).toEqual([]);
        expect(await getValues(stranger, 'types')).toEqual([]);

        expect(await getValues(admin, 'names')).toEqual(
            sorted([
                '/odom',
                '/camera/image',
                '/camera/depth',
                '/imu',
                '/gps',
                '/expired',
                '/hidden',
            ]),
        );
        expect(await getValues(admin, 'types')).toEqual(
            sorted([
                'nav_msgs/Odometry',
                'sensor_msgs/Image',
                'sensor_msgs/Imu',
                'sensor_msgs/NavSatFix',
                'expired_msgs/Expired',
                'hidden_msgs/Hidden',
            ]),
        );
    });

    test('should skip topics of deleted files, missions and projects', async () => {
        const { user: owner } = await generateAndFetchDatabaseUser(
            'internal',
            'user',
        );
        const { user: reader } = await generateAndFetchDatabaseUser(
            'external',
            'user',
        );

        const live = await createMission(owner);
        const deletedMission = await createMission(owner);
        const deletedProject = await createMission(owner);

        await addFile(owner, live.missionUuid, [['/live', 'live_msgs/Live']]);
        const deletedFile = await addFile(owner, live.missionUuid, [
            ['/deleted_file', 'deleted_msgs/File'],
        ]);
        await addFile(owner, deletedMission.missionUuid, [
            ['/deleted_mission', 'deleted_msgs/Mission'],
        ]);
        await addFile(owner, deletedProject.missionUuid, [
            ['/deleted_project', 'deleted_msgs/Project'],
        ]);

        for (const { projectUuid } of [live, deletedMission, deletedProject]) {
            await grantProject(reader, projectUuid);
        }

        await database.getRepository(FileEntity).softDelete(deletedFile.uuid);
        await database
            .getRepository(MissionEntity)
            .softDelete(deletedMission.missionUuid);
        await database
            .getRepository(ProjectEntity)
            .softDelete(deletedProject.projectUuid);

        expect(await getValues(reader, 'names')).toEqual(['/live']);
        expect(await getValues(reader, 'types')).toEqual(['live_msgs/Live']);
    });
});
