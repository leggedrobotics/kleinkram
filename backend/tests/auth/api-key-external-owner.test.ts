import { EmailLookupLimiter } from '@/services/email-lookup-limiter.service';
import { UserService } from '@/services/user.service';
import {
    ApiKeyEntity,
    ApiKeyPrefix,
    issueApiKey,
    MissionAccessViewEntity,
    MissionEntity,
    ProjectAccessViewEntity,
    ProjectEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import {
    AccessGroupConfig,
    AccessGroupRights,
    KeyTypes,
} from '@kleinkram/shared';
import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
    database,
    getUserFromDatabase,
    mockDatabaseUser,
} from '../utils/database-utilities';
import { createActionApiKey, setupDatabaseHooks } from '../utils/test-helpers';

const DAY_MS = 24 * 60 * 60 * 1000;

const GROUP_UUID = '00000000-aaaa-bbbb-cccc-000000000001';

const openConfig: AccessGroupConfig = {
    emails: [{ email: 'leggedrobotics.com', access_groups: [GROUP_UUID] }],
    access_groups: [{ name: 'Internal', uuid: GROUP_UUID, rights: 10 }],
};

const restrictedConfig: AccessGroupConfig = {
    ...openConfig,
    allow_external_users: false,
};

const userServiceFor = (config: AccessGroupConfig): UserService =>
    new UserService(
        database.getRepository(UserEntity),
        database.getRepository(ProjectAccessViewEntity),
        database.getRepository(ApiKeyEntity),
        database.getRepository(MissionAccessViewEntity),
        // only used by the user search
        {} as EmailLookupLimiter,
        {
            getOrThrow: (key: string) => {
                if (key !== 'accessConfig') throw new Error(`no ${key}`);
                return config;
            },
        } as unknown as ConfigService,
    );

/** a personal key of the user that reaches all of their projects */
const createPersonalKey = async (user: UserEntity): Promise<string> => {
    const issued = issueApiKey(ApiKeyPrefix.PERSONAL);
    const repository = database.getRepository(ApiKeyEntity);
    await repository.save(
        repository.create({
            keyDigest: issued.keyDigest,
            displayHint: issued.displayHint,
            // eslint-disable-next-line @typescript-eslint/naming-convention
            key_type: KeyTypes.PERSONAL,
            name: 'test key',
            expiresAt: new Date(Date.now() + 30 * DAY_MS),
            allProjects: true,
            rights: AccessGroupRights.READ,
            user,
        }),
    );
    return issued.plaintext;
};

const createUser = async (email: string): Promise<UserEntity> =>
    getUserFromDatabase(await mockDatabaseUser(email));

describe('API keys of users who may no longer sign in', () => {
    setupDatabaseHooks();

    test('if external users are not allowed, should refuse the personal key of a user whose email matches no entry', async () => {
        const user = await createUser('someone@third-party.com');
        const key = await createPersonalKey(user);

        await expect(
            userServiceFor(restrictedConfig).findUserByAPIKey(key),
        ).rejects.toThrow(UnauthorizedException);
    });

    test('if external users are not allowed, should accept the personal key of a user whose email matches an entry', async () => {
        const user = await createUser('someone@leggedrobotics.com');
        const key = await createPersonalKey(user);

        const { user: resolved } =
            await userServiceFor(restrictedConfig).findUserByAPIKey(key);

        expect(resolved.uuid).toBe(user.uuid);
    });

    test('if external users are allowed, should accept the personal key of a user whose email matches no entry', async () => {
        const user = await createUser('someone@third-party.com');
        const key = await createPersonalKey(user);

        const { user: resolved } =
            await userServiceFor(openConfig).findUserByAPIKey(key);

        expect(resolved.uuid).toBe(user.uuid);
    });

    test('if external users are not allowed, should accept the action key of a user whose email matches no entry', async () => {
        const user = await createUser('someone@third-party.com');
        const project = await database.getRepository(ProjectEntity).save({
            name: 'external_owner_project',
            description: 'API key owner test project',
            creator: user,
        });
        const mission = await database.getRepository(MissionEntity).save({
            name: 'external_owner_mission',
            project,
            creator: user,
            date: new Date(),
        });
        const key = await createActionApiKey({
            missionUuid: mission.uuid,
            userUuid: user.uuid,
            rights: AccessGroupRights.READ,
        });

        const { user: resolved } = await userServiceFor(
            restrictedConfig,
        ).findUserByAPIKey(key.apikey);

        expect(resolved.uuid).toBe(user.uuid);
    });
});
