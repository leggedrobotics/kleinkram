import { AuthService, createNewUser } from '@/services/auth.service';
import { SessionService } from '@/services/session.service';
import { SystemAuditLogService } from '@/services/system-audit-log.service';
import { UserEmailService } from '@/services/user-email.service';
import {
    AccessGroupEntity,
    AccountEntity,
    AffiliationGroupService,
    GroupMembershipEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import { SessionEntity } from '@kleinkram/backend-common/entities/auth/session.entity';
import { SystemEventEntity } from '@kleinkram/backend-common/entities/system/system-event.entity';
import env from '@kleinkram/backend-common/environment';
import {
    AccessGroupConfig,
    Providers,
    SessionKind,
    SystemEventType,
    UserRole,
} from '@kleinkram/shared';
import {
    BadRequestException,
    ConflictException,
    NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { IsNull } from 'typeorm';
import { DEFAULT_URL } from '../auth/utilities';
import { HeaderCreator } from '../utils/api-calls';
import {
    database,
    getUserFromDatabase,
    mockDatabaseUser,
} from '../utils/database-utilities';
import { setupDatabaseHooks } from '../utils/test-helpers';

const RSL_GROUP = '00000000-aaaa-bbbb-cccc-000000000011';
const ETH_GROUP = '00000000-aaaa-bbbb-cccc-000000000012';

const baseConfig: AccessGroupConfig = {
    emails: [
        { email: 'leggedrobotics.com', access_groups: [RSL_GROUP] },
        { email: 'ethz.ch', access_groups: [ETH_GROUP] },
    ],
    access_groups: [
        { name: 'Email Test RSL', uuid: RSL_GROUP, rights: 10 },
        { name: 'Email Test ETH', uuid: ETH_GROUP, rights: 10 },
    ],
};

const restrictedConfig: AccessGroupConfig = {
    ...baseConfig,
    allow_external_users: false,
};

const configServiceFor = (config: AccessGroupConfig): ConfigService =>
    ({
        get: (key: string) => (key === 'accessConfig' ? config : undefined),
        getOrThrow: (key: string) => {
            if (key !== 'accessConfig') throw new Error(`no ${key}`);
            return config;
        },
    }) as unknown as ConfigService;

const jwtService = new JwtService({ secret: env.JWT_SECRET });

const sessionServiceFor = (config: AccessGroupConfig): SessionService =>
    new SessionService(
        database.getRepository(SessionEntity),
        jwtService,
        configServiceFor(config),
    );

const groupsOf = async (userUuid: string): Promise<string[]> => {
    const memberships = await database
        .getRepository(GroupMembershipEntity)
        .find({
            where: { user: { uuid: userUuid } },
            relations: { accessGroup: true },
        });
    return memberships
        .map((membership) => membership.accessGroup?.uuid)
        .filter((uuid) => uuid === RSL_GROUP || uuid === ETH_GROUP);
};

const storedEmail = async (userUuid: string): Promise<string | undefined> => {
    const user = await database.getRepository(UserEntity).findOneOrFail({
        where: { uuid: userUuid },
        select: { uuid: true, email: true },
    });
    return user.email;
};

describe('Change user email (admin)', () => {
    setupDatabaseHooks();

    let affiliationGroupService: AffiliationGroupService;
    let admin: UserEntity;

    const serviceFor = (config: AccessGroupConfig): UserEmailService =>
        new UserEmailService(
            database,
            affiliationGroupService,
            new SystemAuditLogService(
                database,
                database.getRepository(SystemEventEntity),
            ),
            sessionServiceFor(config),
            configServiceFor(config),
        );

    const createUser = (oauthID: string, email: string): Promise<UserEntity> =>
        createNewUser(
            baseConfig,
            database.getRepository(UserEntity),
            database.getRepository(AccountEntity),
            affiliationGroupService,
            {
                oauthID,
                provider: Providers.GITHUB,
                email,
                username: `User ${oauthID}`,
                picture: '',
            },
        );

    beforeAll(() => {
        affiliationGroupService = new AffiliationGroupService(
            database.getRepository(AccessGroupEntity),
            database.getRepository(GroupMembershipEntity),
        );
    });

    beforeEach(async () => {
        await affiliationGroupService.upsertAccessGroups(baseConfig);
        admin = await getUserFromDatabase(
            await mockDatabaseUser(
                'email-admin@example.com',
                'Email Admin',
                UserRole.ADMIN,
            ),
        );
    });

    test('should store the new email', async () => {
        const user = await createUser('gh-store', 'store@leggedrobotics.com');

        await serviceFor(baseConfig).changeEmail(
            admin,
            user.uuid,
            'store@gmail.com',
        );

        expect(await storedEmail(user.uuid)).toBe('store@gmail.com');
    });

    test('should remove the user from the affiliation groups of the old address', async () => {
        const user = await createUser('gh-leave', 'leave@leggedrobotics.com');
        expect(await groupsOf(user.uuid)).toEqual([RSL_GROUP]);

        await serviceFor(baseConfig).changeEmail(
            admin,
            user.uuid,
            'leave@gmail.com',
        );

        expect(await groupsOf(user.uuid)).toEqual([]);
    });

    test('should add the user to the affiliation groups of the new address', async () => {
        const user = await createUser('gh-move', 'move@leggedrobotics.com');

        await serviceFor(baseConfig).changeEmail(
            admin,
            user.uuid,
            'move@ethz.ch',
        );

        expect(await groupsOf(user.uuid)).toEqual([ETH_GROUP]);
    });

    test('should keep the new affiliation groups on the next start', async () => {
        const user = await createUser(
            'gh-restart',
            'restart@leggedrobotics.com',
        );
        await serviceFor(baseConfig).changeEmail(
            admin,
            user.uuid,
            'restart@ethz.ch',
        );

        await affiliationGroupService.syncAccessGroups(
            baseConfig,
            database.getRepository(UserEntity),
        );

        expect(await groupsOf(user.uuid)).toEqual([ETH_GROUP]);
    });

    test('should end every session of the user', async () => {
        const user = await createUser(
            'gh-sessions',
            'sessions@leggedrobotics.com',
        );
        await sessionServiceFor(baseConfig).create(user, {
            kind: SessionKind.WEB,
        });
        await sessionServiceFor(baseConfig).create(user, {
            kind: SessionKind.CLI,
        });

        await serviceFor(baseConfig).changeEmail(
            admin,
            user.uuid,
            'sessions@gmail.com',
        );

        const active = await database.getRepository(SessionEntity).count({
            where: { userUuid: user.uuid, revokedAt: IsNull() },
        });
        expect(active).toBe(0);
    });

    test('should record the change in the audit log', async () => {
        const user = await createUser('gh-audit', 'audit@leggedrobotics.com');

        await serviceFor(baseConfig).changeEmail(
            admin,
            user.uuid,
            'audit@gmail.com',
        );

        const events = await database.getRepository(SystemEventEntity).find({
            where: { type: SystemEventType.USER_EMAIL_CHANGED },
            relations: { actor: true },
        });
        expect(events).toHaveLength(1);
        expect(events[0]?.actor?.uuid).toBe(admin.uuid);
        expect(events[0]?.details).toEqual({
            userUuid: user.uuid,
            userName: user.name,
            from: 'audit@leggedrobotics.com',
            to: 'audit@gmail.com',
        });
    });

    test('should let the user sign in again without regaining the groups of a still verified old address', async () => {
        const user = await createUser('gh-signin', 'signin@leggedrobotics.com');
        await serviceFor(baseConfig).changeEmail(
            admin,
            user.uuid,
            'signin@gmail.com',
        );

        const signedIn = await new AuthService(
            database.getRepository(AccountEntity),
            database.getRepository(UserEntity),
            affiliationGroupService,
            configServiceFor(baseConfig),
        ).validateAndCreateUserByGitHub({
            id: 'gh-signin',
            displayName: user.name,
            photos: [{ value: '' }],
            emails: [
                {
                    value: 'signin@leggedrobotics.com',
                    primary: true,
                    verified: true,
                },
                { value: 'signin@gmail.com', primary: false, verified: true },
            ],
        });

        expect(signedIn.uuid).toBe(user.uuid);
        expect(await groupsOf(user.uuid)).toEqual([]);
    });

    test('if another user has the address in any case, should refuse with a conflict', async () => {
        const user = await createUser(
            'gh-conflict',
            'conflict@leggedrobotics.com',
        );
        await createUser('gh-taken', 'taken@gmail.com');

        await expect(
            serviceFor(baseConfig).changeEmail(
                admin,
                user.uuid,
                'Taken@Gmail.com',
            ),
        ).rejects.toThrow(ConflictException);
        expect(await storedEmail(user.uuid)).toBe(
            'conflict@leggedrobotics.com',
        );
    });

    test('if the address is unchanged, should refuse the request', async () => {
        const user = await createUser('gh-same', 'same@leggedrobotics.com');

        await expect(
            serviceFor(baseConfig).changeEmail(
                admin,
                user.uuid,
                'SAME@leggedrobotics.com',
            ),
        ).rejects.toThrow(BadRequestException);
    });

    test('if external users are not allowed, should refuse an address of another domain', async () => {
        const user = await createUser(
            'gh-restricted',
            'restricted@leggedrobotics.com',
        );

        await expect(
            serviceFor(restrictedConfig).changeEmail(
                admin,
                user.uuid,
                'restricted@gmail.com',
            ),
        ).rejects.toThrow(BadRequestException);
        expect(await groupsOf(user.uuid)).toEqual([RSL_GROUP]);
    });

    test('if an admin changes their own email, should refuse the request', async () => {
        await expect(
            serviceFor(baseConfig).changeEmail(
                admin,
                admin.uuid,
                'email-admin@gmail.com',
            ),
        ).rejects.toThrow(BadRequestException);
    });

    test('if the user does not exist, should answer not found', async () => {
        await expect(
            serviceFor(baseConfig).changeEmail(
                admin,
                '00000000-0000-4000-8000-000000000099',
                'nobody@gmail.com',
            ),
        ).rejects.toThrow(NotFoundException);
    });

    test('if a user who is not an admin calls the endpoint, should answer 403', async () => {
        const caller = await getUserFromDatabase(
            await mockDatabaseUser('email-caller@leggedrobotics.com'),
        );
        const target = await createUser(
            'gh-forbidden',
            'forbidden@leggedrobotics.com',
        );
        const headers = new HeaderCreator(caller);
        headers.addHeader('Content-Type', 'application/json');

        const response = await fetch(
            `${DEFAULT_URL}/users/${target.uuid}/email`,
            {
                method: 'PUT',
                headers: headers.getHeaders(),
                body: JSON.stringify({ email: 'forbidden@gmail.com' }),
            },
        );

        expect(response.status).toBe(403);
        expect(await storedEmail(target.uuid)).toBe(
            'forbidden@leggedrobotics.com',
        );
    });
});

describe('Access group list for admins', () => {
    setupDatabaseHooks();

    test('if an admin lists the users, should include their emails', async () => {
        const admin = await getUserFromDatabase(
            await mockDatabaseUser(
                'list-admin@example.com',
                'List Admin',
                UserRole.ADMIN,
            ),
        );
        await mockDatabaseUser('listed@leggedrobotics.com', 'Listed Person');

        const response = await fetch(
            `${DEFAULT_URL}/access-groups?type=PRIMARY&search=Listed%20Person&skip=0&take=10`,
            { headers: new HeaderCreator(admin).getHeaders() },
        );

        expect(response.status).toBe(200);
        const body = (await response.json()) as {
            data: { memberships: { user: { email: string | null } }[] }[];
        };
        expect(body.data[0]?.memberships[0]?.user.email).toBe(
            'listed@leggedrobotics.com',
        );
    });

    test('if a user who is not an admin lists the users, should leave the emails out', async () => {
        const caller = await getUserFromDatabase(
            await mockDatabaseUser('list-caller@leggedrobotics.com'),
        );
        await mockDatabaseUser('hidden@ethz.ch', 'Hidden Person');

        const response = await fetch(
            `${DEFAULT_URL}/access-groups?type=PRIMARY&search=Hidden%20Person&skip=0&take=10`,
            { headers: new HeaderCreator(caller).getHeaders() },
        );

        expect(response.status).toBe(200);
        const body = (await response.json()) as {
            data: { memberships: { user: { email: string | null } }[] }[];
        };
        for (const group of body.data) {
            for (const membership of group.memberships) {
                expect(membership.user.email).toBeNull();
            }
        }
    });
});
