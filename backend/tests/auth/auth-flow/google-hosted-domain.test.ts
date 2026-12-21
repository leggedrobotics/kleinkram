import { AuthAuditService } from '@/services/auth-audit.service';
import {
    AuthService,
    createNewUser,
    EXTERNAL_LOGIN_REFUSED_MESSAGE,
} from '@/services/auth.service';
import {
    InvalidSessionError,
    SessionService,
} from '@/services/session.service';
import {
    AccessGroupEntity,
    AccountEntity,
    AffiliationGroupService,
    GroupMembershipEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import { AuthEventEntity } from '@kleinkram/backend-common/entities/auth/auth-event.entity';
import { SessionEntity } from '@kleinkram/backend-common/entities/auth/session.entity';
import env from '@kleinkram/backend-common/environment';
import {
    AccessGroupConfig,
    CookieNames,
    Providers,
    SessionKind,
} from '@kleinkram/shared';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { database } from '../../utils/database-utilities';
import { setupDatabaseHooks } from '../../utils/test-helpers';

const WORKSPACE_GROUP = '00000000-aaaa-bbbb-cccc-0000000000a1';
const DOMAIN_GROUP = '00000000-aaaa-bbbb-cccc-0000000000b2';

const accessGroups = [
    { name: 'RoboticsCorp Workspace', uuid: WORKSPACE_GROUP, rights: 10 },
    { name: 'RoboticsCorp Domain', uuid: DOMAIN_GROUP, rights: 10 },
];

/** roboticscorp.com logins join only through Google Workspace */
const workspaceConfig: AccessGroupConfig = {
    emails: [
        {
            email: 'roboticscorp.com',
            google_hosted_domain: 'roboticscorp.com',
            access_groups: [WORKSPACE_GROUP],
        },
    ],
    access_groups: accessGroups,
};

const restrictedWorkspaceConfig: AccessGroupConfig = {
    ...workspaceConfig,
    allow_external_users: false,
};

/** the same domain without a hosted domain requirement */
const domainOnlyConfig: AccessGroupConfig = {
    emails: [{ email: 'roboticscorp.com', access_groups: [DOMAIN_GROUP] }],
    access_groups: accessGroups,
};

const configServiceFor = (config: AccessGroupConfig): ConfigService =>
    ({
        get: (key: string) => (key === 'accessConfig' ? config : undefined),
        getOrThrow: (key: string) => {
            if (key !== 'accessConfig') throw new Error(`no ${key}`);
            return config;
        },
    }) as unknown as ConfigService;

const sessionServiceFor = (config: AccessGroupConfig): SessionService =>
    new SessionService(
        database.getRepository(SessionEntity),
        new JwtService({ secret: env.JWT_SECRET }),
        configServiceFor(config),
        new AuthAuditService(database.getRepository(AuthEventEntity)),
    );

/** a Google profile as passport-google-oauth20 builds it from userinfo */
const googleProfile = (id: string, email: string, hd?: string) => ({
    id,
    emails: [{ value: email, verified: true }],
    displayName: 'Test User',
    photos: [{ value: '' }],
    _json: { sub: id, email, email_verified: true, hd },
});

const githubProfile = (id: string, email: string) => ({
    id,
    emails: [{ value: email, primary: true, verified: true }],
    displayName: 'Test User',
    photos: [{ value: '' }],
});

const groupUuidsOf = async (userUuid: string): Promise<string[]> => {
    const memberships = await database
        .getRepository(GroupMembershipEntity)
        .find({
            where: { user: { uuid: userUuid } },
            relations: { accessGroup: true },
        });
    return memberships
        .map((membership) => membership.accessGroup?.uuid)
        .filter(
            (uuid): uuid is string =>
                uuid === WORKSPACE_GROUP || uuid === DOMAIN_GROUP,
        );
};

const storedHostedDomainOf = async (
    userUuid: string,
): Promise<string | null | undefined> => {
    const account = await database.getRepository(AccountEntity).findOneOrFail({
        where: { user: { uuid: userUuid } },
    });
    return account.hostedDomain;
};

describe('Google hosted domain in the access config', () => {
    setupDatabaseHooks();

    let affiliationGroupService: AffiliationGroupService;

    const authServiceFor = (config: AccessGroupConfig): AuthService =>
        new AuthService(
            database.getRepository(AccountEntity),
            database.getRepository(UserEntity),
            affiliationGroupService,
            configServiceFor(config),
        );

    const sync = (config: AccessGroupConfig): Promise<void> =>
        affiliationGroupService.syncAccessGroups(
            config,
            database.getRepository(UserEntity),
        );

    beforeAll(() => {
        affiliationGroupService = new AffiliationGroupService(
            database.getRepository(AccessGroupEntity),
            database.getRepository(GroupMembershipEntity),
        );
    });

    beforeEach(async () => {
        await affiliationGroupService.upsertAccessGroups(workspaceConfig);
    });

    describe('login', () => {
        test('should add a Google login with a matching hosted domain to the groups of the entry', async () => {
            const user = await authServiceFor(
                workspaceConfig,
            ).validateAndCreateUserByGoogle(
                googleProfile(
                    'google-workspace',
                    'alice@roboticscorp.com',
                    'roboticscorp.com',
                ),
            );

            expect(await groupUuidsOf(user.uuid)).toEqual([WORKSPACE_GROUP]);
        });

        test('should match the hosted domain ignoring case', async () => {
            const user = await authServiceFor(
                workspaceConfig,
            ).validateAndCreateUserByGoogle(
                googleProfile(
                    'google-workspace-case',
                    'alice@roboticscorp.com',
                    'RoboticsCorp.com',
                ),
            );

            expect(await groupUuidsOf(user.uuid)).toEqual([WORKSPACE_GROUP]);
        });

        test('if a Google login has no hosted domain, it should not join the groups of the entry', async () => {
            // a personal Google account created with the company address
            const user = await authServiceFor(
                workspaceConfig,
            ).validateAndCreateUserByGoogle(
                googleProfile('google-personal', 'alice@roboticscorp.com'),
            );

            expect(await groupUuidsOf(user.uuid)).toEqual([]);
        });

        test('if the hosted domain of a Google login differs, it should not join the groups of the entry', async () => {
            const user = await authServiceFor(
                workspaceConfig,
            ).validateAndCreateUserByGoogle(
                googleProfile(
                    'google-other-org',
                    'alice@roboticscorp.com',
                    'other-org.com',
                ),
            );

            expect(await groupUuidsOf(user.uuid)).toEqual([]);
        });

        test('if a GitHub login has a verified email on the domain, it should not join the groups of the entry', async () => {
            const user = await authServiceFor(
                workspaceConfig,
            ).validateAndCreateUserByGitHub(
                githubProfile('github-company', 'alice@roboticscorp.com'),
            );

            expect(await groupUuidsOf(user.uuid)).toEqual([]);
        });

        test('if an entry sets no hosted domain, a GitHub login should join its groups by email domain', async () => {
            const user = await authServiceFor(
                domainOnlyConfig,
            ).validateAndCreateUserByGitHub(
                githubProfile('github-domain-only', 'bob@roboticscorp.com'),
            );

            expect(await groupUuidsOf(user.uuid)).toEqual([DOMAIN_GROUP]);
        });

        test('should store the hosted domain of every Google login on the account', async () => {
            const authService = authServiceFor(workspaceConfig);
            const user = await authService.validateAndCreateUserByGoogle(
                googleProfile(
                    'google-stored',
                    'carol@roboticscorp.com',
                    'roboticscorp.com',
                ),
            );
            expect(await storedHostedDomainOf(user.uuid)).toBe(
                'roboticscorp.com',
            );

            await authService.validateAndCreateUserByGoogle(
                googleProfile('google-stored', 'carol@roboticscorp.com'),
            );
            expect(await storedHostedDomainOf(user.uuid)).toBeNull();
        });

        test('if a Google login no longer has the hosted domain, it should leave the groups of the entry', async () => {
            const authService = authServiceFor(workspaceConfig);
            const user = await authService.validateAndCreateUserByGoogle(
                googleProfile(
                    'google-left-workspace',
                    'erin@roboticscorp.com',
                    'roboticscorp.com',
                ),
            );
            expect(await groupUuidsOf(user.uuid)).toEqual([WORKSPACE_GROUP]);

            await authService.validateAndCreateUserByGoogle(
                googleProfile('google-left-workspace', 'erin@roboticscorp.com'),
            );

            expect(await groupUuidsOf(user.uuid)).toEqual([]);
        });

        test('if a Google login regains the hosted domain, it should join the groups of the entry again', async () => {
            const authService = authServiceFor(workspaceConfig);
            const user = await authService.validateAndCreateUserByGoogle(
                googleProfile('google-rejoined', 'frank@roboticscorp.com'),
            );
            expect(await groupUuidsOf(user.uuid)).toEqual([]);

            await authService.validateAndCreateUserByGoogle(
                googleProfile(
                    'google-rejoined',
                    'frank@roboticscorp.com',
                    'roboticscorp.com',
                ),
            );

            expect(await groupUuidsOf(user.uuid)).toEqual([WORKSPACE_GROUP]);
        });

        test('should pass the hd of a fake OAuth user on like a Google login', async () => {
            const user = await authServiceFor(
                workspaceConfig,
            ).validateAndCreateUserByFakeOAuth({
                id: 'fake-workspace',
                email: 'dave@roboticscorp.com',
                hd: 'roboticscorp.com',
                displayName: 'Dave',
                photo: '',
            });

            expect(await groupUuidsOf(user.uuid)).toEqual([WORKSPACE_GROUP]);
        });
    });

    describe('sync on start-up', () => {
        test('should remove memberships of the entry from users without a matching stored hosted domain', async () => {
            await affiliationGroupService.upsertAccessGroups(domainOnlyConfig);
            const user = await authServiceFor(
                domainOnlyConfig,
            ).validateAndCreateUserByGitHub(
                githubProfile('github-before-switch', 'erin@roboticscorp.com'),
            );
            // the entry gets google_hosted_domain and moves to another group
            await database.getRepository(GroupMembershipEntity).save({
                user: { uuid: user.uuid },
                accessGroup: { uuid: WORKSPACE_GROUP },
            });

            await sync(workspaceConfig);

            expect(await groupUuidsOf(user.uuid)).toEqual([]);
        });

        test('should not add users without a matching stored hosted domain to the groups of the entry', async () => {
            const user = await authServiceFor(
                workspaceConfig,
            ).validateAndCreateUserByGoogle(
                googleProfile('google-sync-personal', 'frank@roboticscorp.com'),
            );

            await sync(workspaceConfig);

            expect(await groupUuidsOf(user.uuid)).toEqual([]);
        });

        test('should keep users with a matching stored hosted domain in the groups of the entry', async () => {
            const user = await authServiceFor(
                workspaceConfig,
            ).validateAndCreateUserByGoogle(
                googleProfile(
                    'google-sync-workspace',
                    'grace@roboticscorp.com',
                    'roboticscorp.com',
                ),
            );
            await database
                .getRepository(GroupMembershipEntity)
                .delete({ user: { uuid: user.uuid } });

            await sync(workspaceConfig);

            expect(await groupUuidsOf(user.uuid)).toEqual([WORKSPACE_GROUP]);
        });
    });

    describe('with allow_external_users: false', () => {
        test('should let a Google login with a matching hosted domain sign in', async () => {
            const user = await authServiceFor(
                restrictedWorkspaceConfig,
            ).validateAndCreateUserByGoogle(
                googleProfile(
                    'google-restricted-workspace',
                    'heidi@roboticscorp.com',
                    'roboticscorp.com',
                ),
            );

            expect(user.uuid).toBeDefined();
        });

        test('should refuse a Google login without a matching hosted domain', async () => {
            await expect(
                authServiceFor(
                    restrictedWorkspaceConfig,
                ).validateAndCreateUserByGoogle(
                    googleProfile(
                        'google-restricted-personal',
                        'ivan@roboticscorp.com',
                    ),
                ),
            ).rejects.toThrow(EXTERNAL_LOGIN_REFUSED_MESSAGE);
        });

        test('should refuse a GitHub login with a verified email on the domain', async () => {
            await expect(
                authServiceFor(
                    restrictedWorkspaceConfig,
                ).validateAndCreateUserByGitHub(
                    githubProfile('github-restricted', 'judy@roboticscorp.com'),
                ),
            ).rejects.toThrow(EXTERNAL_LOGIN_REFUSED_MESSAGE);
        });

        test('should refuse createNewUser without a matching hosted domain', async () => {
            await expect(
                createNewUser(
                    restrictedWorkspaceConfig,
                    database.getRepository(UserEntity),
                    database.getRepository(AccountEntity),
                    affiliationGroupService,
                    {
                        oauthID: 'direct-personal',
                        provider: Providers.GOOGLE,
                        email: 'kim@roboticscorp.com',
                        username: 'Kim',
                        picture: '',
                    },
                ),
            ).rejects.toThrow(EXTERNAL_LOGIN_REFUSED_MESSAGE);
        });

        test('should refuse an existing user whose Google login no longer has the hosted domain', async () => {
            const authService = authServiceFor(restrictedWorkspaceConfig);
            await authService.validateAndCreateUserByGoogle(
                googleProfile(
                    'google-removed-from-org',
                    'liam@roboticscorp.com',
                    'roboticscorp.com',
                ),
            );

            await expect(
                authService.validateAndCreateUserByGoogle(
                    googleProfile(
                        'google-removed-from-org',
                        'liam@roboticscorp.com',
                    ),
                ),
            ).rejects.toThrow(EXTERNAL_LOGIN_REFUSED_MESSAGE);
        });

        test('if a refused Google login no longer has the hosted domain, it should end the running sessions of the user', async () => {
            const authService = authServiceFor(restrictedWorkspaceConfig);
            const sessionService = sessionServiceFor(restrictedWorkspaceConfig);
            const user = await authService.validateAndCreateUserByGoogle(
                googleProfile(
                    'google-left-org-session',
                    'liam@roboticscorp.com',
                    'roboticscorp.com',
                ),
            );
            const { session, tokens } = await sessionService.create(user, {
                kind: SessionKind.WEB,
            });

            await expect(
                authService.validateAndCreateUserByGoogle(
                    googleProfile(
                        'google-left-org-session',
                        'liam@roboticscorp.com',
                    ),
                ),
            ).rejects.toThrow(EXTERNAL_LOGIN_REFUSED_MESSAGE);

            expect(await storedHostedDomainOf(user.uuid)).toBeNull();
            expect(
                await sessionService.findActiveForAccessToken({
                    uuid: user.uuid,
                    sid: session.uuid,
                }),
            ).toBeNull();
            await expect(
                sessionService.refresh(
                    tokens[CookieNames.REFRESH_TOKEN],
                    undefined,
                ),
            ).rejects.toThrow(InvalidSessionError);
        });

        test('if a refused Google login gains the hosted domain, it should not store it for the running sessions of the user', async () => {
            const user = await authServiceFor(
                workspaceConfig,
            ).validateAndCreateUserByGoogle(
                googleProfile('google-gains-org', 'noah@roboticscorp.com'),
            );
            const sessionService = sessionServiceFor(restrictedWorkspaceConfig);
            const { session } = await sessionService.create(user, {
                kind: SessionKind.WEB,
            });

            await expect(
                authServiceFor(
                    restrictedWorkspaceConfig,
                ).validateAndCreateUserByGoogle(
                    googleProfile(
                        'google-gains-org',
                        'noah@elsewhere.org',
                        'roboticscorp.com',
                    ),
                ),
            ).rejects.toThrow(EXTERNAL_LOGIN_REFUSED_MESSAGE);

            expect(await storedHostedDomainOf(user.uuid)).toBeNull();
            expect(
                await sessionService.findActiveForAccessToken({
                    uuid: user.uuid,
                    sid: session.uuid,
                }),
            ).toBeNull();
        });

        test('should refuse to refresh the session of a user without a matching stored hosted domain', async () => {
            const user = await authServiceFor(
                domainOnlyConfig,
            ).validateAndCreateUserByGitHub(
                githubProfile('github-session', 'mia@roboticscorp.com'),
            );
            const { tokens } = await sessionServiceFor(domainOnlyConfig).create(
                user,
                { kind: SessionKind.WEB },
            );

            await expect(
                sessionServiceFor(restrictedWorkspaceConfig).refresh(
                    tokens[CookieNames.REFRESH_TOKEN],
                    undefined,
                ),
            ).rejects.toThrow(InvalidSessionError);
        });

        test('should accept the access token of a user with a matching stored hosted domain', async () => {
            const user = await authServiceFor(
                restrictedWorkspaceConfig,
            ).validateAndCreateUserByGoogle(
                googleProfile(
                    'google-token-workspace',
                    'noah@roboticscorp.com',
                    'roboticscorp.com',
                ),
            );
            const { session } = await sessionServiceFor(
                restrictedWorkspaceConfig,
            ).create(user, { kind: SessionKind.WEB });

            expect(
                await sessionServiceFor(
                    restrictedWorkspaceConfig,
                ).findActiveForAccessToken({
                    uuid: user.uuid,
                    sid: session.uuid,
                }),
            ).not.toBeNull();
        });

        test('should reject the access token of a user without a matching stored hosted domain', async () => {
            const user = await authServiceFor(
                domainOnlyConfig,
            ).validateAndCreateUserByGitHub(
                githubProfile('github-token', 'olivia@roboticscorp.com'),
            );
            const { session } = await sessionServiceFor(
                domainOnlyConfig,
            ).create(user, { kind: SessionKind.WEB });

            expect(
                await sessionServiceFor(
                    restrictedWorkspaceConfig,
                ).findActiveForAccessToken({
                    uuid: user.uuid,
                    sid: session.uuid,
                }),
            ).toBeNull();
        });
    });
});
