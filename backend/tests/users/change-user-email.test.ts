import { AuthAuditService } from '@/services/auth-audit.service';
import { AuthService, createNewUser } from '@/services/auth.service';
import { SessionService } from '@/services/session.service';
import { SystemAuditLogService } from '@/services/system-audit-log.service';
import { UserEmailService } from '@/services/user-email.service';
import { UserSignOutService } from '@/services/user-sign-out.service';
import { AuthFlowException } from '@/types/auth-flow-exception';
import {
    AccessGroupEntity,
    AccountEntity,
    AffiliationGroupService,
    ApiKeyEntity,
    ApiKeyPrefix,
    GroupMembershipEntity,
    issueApiKey,
    UserEntity,
} from '@kleinkram/backend-common';
import { AuthEventEntity } from '@kleinkram/backend-common/entities/auth/auth-event.entity';
import { SessionEntity } from '@kleinkram/backend-common/entities/auth/session.entity';
import { SystemEventEntity } from '@kleinkram/backend-common/entities/system/system-event.entity';
import env from '@kleinkram/backend-common/environment';
import {
    AccessGroupConfig,
    AccessGroupRights,
    KeyTypes,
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
import {
    runDuringKeyRename,
    setupDatabaseHooks,
    waitForBlockedQuery,
} from '../utils/test-helpers';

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

const workspaceConfig: AccessGroupConfig = {
    ...baseConfig,
    emails: [
        { email: 'leggedrobotics.com', access_groups: [RSL_GROUP] },
        {
            email: 'ethz.ch',
            access_groups: [ETH_GROUP],
            // eslint-disable-next-line @typescript-eslint/naming-convention
            google_hosted_domain: 'ethz.ch',
        },
    ],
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
        new AuthAuditService(database.getRepository(AuthEventEntity)),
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

    const serviceFor = (config: AccessGroupConfig): UserEmailService => {
        const systemAuditLogService = new SystemAuditLogService(
            database,
            database.getRepository(SystemEventEntity),
        );
        const sessionService = sessionServiceFor(config);
        return new UserEmailService(
            database,
            affiliationGroupService,
            systemAuditLogService,
            sessionService,
            configServiceFor(config),
            new UserSignOutService(
                database,
                sessionService,
                systemAuditLogService,
                new AuthAuditService(database.getRepository(AuthEventEntity)),
            ),
        );
    };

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

    test('if the domain requires Google Workspace and the account belongs to it, should add the user to its groups', async () => {
        const user = await createUser('gh-hd', 'hd@leggedrobotics.com');
        await database
            .getRepository(AccountEntity)
            .update({ oauthID: 'gh-hd' }, { hostedDomain: 'ethz.ch' });

        await serviceFor(workspaceConfig).changeEmail(
            admin,
            user.uuid,
            'hd@ethz.ch',
        );

        expect(await groupsOf(user.uuid)).toEqual([ETH_GROUP]);
    });

    test('if the domain requires Google Workspace and the account does not belong to it, should not add the user to its groups', async () => {
        const user = await createUser('gh-no-hd', 'nohd@leggedrobotics.com');

        await serviceFor(workspaceConfig).changeEmail(
            admin,
            user.uuid,
            'nohd@ethz.ch',
        );

        expect(await groupsOf(user.uuid)).toEqual([]);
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

    test('should revoke the personal API keys of the user', async () => {
        const user = await createUser('gh-keys', 'keys@leggedrobotics.com');
        const keys = database.getRepository(ApiKeyEntity);
        const issued = issueApiKey(ApiKeyPrefix.PERSONAL);
        const key = await keys.save(
            keys.create({
                keyDigest: issued.keyDigest,
                displayHint: issued.displayHint,
                key_type: KeyTypes.PERSONAL,
                user,
                name: 'laptop',
                rights: AccessGroupRights.READ,
                allProjects: true,
                expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
            }),
        );

        await serviceFor(baseConfig).changeEmail(
            admin,
            user.uuid,
            'keys@gmail.com',
        );

        // revoked keys are soft-deleted
        expect(await keys.count({ where: { uuid: key.uuid } })).toBe(0);
        expect(
            await keys.count({ where: { uuid: key.uuid }, withDeleted: true }),
        ).toBe(1);
        const revoked = await database.getRepository(SystemEventEntity).count({
            where: { type: SystemEventType.API_KEY_REVOKED },
        });
        expect(revoked).toBe(1);
    });

    test('if a rename of a personal key of the user runs at the same time, should finish both', async () => {
        const user = await createUser('gh-rename', 'rename@leggedrobotics.com');
        const keys = database.getRepository(ApiKeyEntity);
        const issued = issueApiKey(ApiKeyPrefix.PERSONAL);
        const key = await keys.save(
            keys.create({
                keyDigest: issued.keyDigest,
                displayHint: issued.displayHint,
                key_type: KeyTypes.PERSONAL,
                user,
                name: 'laptop',
                rights: AccessGroupRights.READ,
                allProjects: true,
                expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
            }),
        );

        const outcome = await runDuringKeyRename(
            { uuid: key.uuid, ownerUuid: user.uuid },
            () =>
                serviceFor(baseConfig).changeEmail(
                    admin,
                    user.uuid,
                    'rename@gmail.com',
                ),
        );

        expect(outcome).not.toHaveProperty('error');
        expect(await storedEmail(user.uuid)).toBe('rename@gmail.com');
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

    test('if an admin changes the email during a login, should refuse the login without restoring the old groups', async () => {
        const user = await createUser('gh-race', 'race@leggedrobotics.com');
        const change = database.createQueryRunner();
        await change.connect();
        await change.startTransaction();
        try {
            // the steps of an email change, held open until the login waits
            await change.query(
                'SELECT uuid FROM "user" WHERE uuid = $1 FOR UPDATE',
                [user.uuid],
            );
            await change.query('UPDATE "user" SET email = $1 WHERE uuid = $2', [
                'race@gmail.com',
                user.uuid,
            ]);
            await change.query(
                'DELETE FROM group_membership WHERE "userUuid" = $1 AND "accessGroupUuid" = $2',
                [user.uuid, RSL_GROUP],
            );

            const login = new AuthService(
                database.getRepository(AccountEntity),
                database.getRepository(UserEntity),
                affiliationGroupService,
                configServiceFor(baseConfig),
            ).validateAndCreateUserByGitHub({
                id: 'gh-race',
                displayName: user.name,
                photos: [{ value: '' }],
                emails: [
                    {
                        value: 'race@leggedrobotics.com',
                        primary: true,
                        verified: true,
                    },
                ],
            });
            const outcome = login
                .then(() => 'signed in')
                .catch((error: unknown) => error);
            // a login that takes no lock finishes before the change commits
            await Promise.race([waitForBlockedQuery(), outcome]);
            await change.commitTransaction();

            expect(await outcome).toBeInstanceOf(AuthFlowException);
        } finally {
            if (change.isTransactionActive) await change.rollbackTransaction();
            await change.release();
        }
        expect(await groupsOf(user.uuid)).toEqual([]);
    });

    test('if the email changed after a login checked it, should end the new session', async () => {
        const user = await createUser('gh-late', 'late@leggedrobotics.com');
        const sessions = sessionServiceFor(baseConfig);
        const { session } = await sessions.create(user, {
            kind: SessionKind.WEB,
        });
        await database.query('UPDATE "user" SET email = $1 WHERE uuid = $2', [
            'late@gmail.com',
            user.uuid,
        ]);

        expect(
            await sessions.confirmLoginEmail(
                session,
                'late@leggedrobotics.com',
            ),
        ).toBe(false);
        const stored = await database
            .getRepository(SessionEntity)
            .findOneByOrFail({ uuid: session.uuid });
        expect(stored.revokedAt).not.toBeNull();
    });

    test('if the email is unchanged after a login, should keep the new session', async () => {
        const user = await createUser('gh-kept', 'kept@leggedrobotics.com');
        const sessions = sessionServiceFor(baseConfig);
        const { session } = await sessions.create(user, {
            kind: SessionKind.WEB,
        });

        expect(
            await sessions.confirmLoginEmail(
                session,
                'kept@leggedrobotics.com',
            ),
        ).toBe(true);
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
