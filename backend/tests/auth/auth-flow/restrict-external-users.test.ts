import { JwtStrategy } from '@/endpoints/auth/jwt.strategy';
import { AuthAuditService } from '@/services/auth-audit.service';
import {
    AuthService,
    createNewUser,
    EXTERNAL_LOGIN_REFUSED_MESSAGE,
    STORED_EMAIL_UNVERIFIED_MESSAGE,
    UNVERIFIED_EMAIL_MESSAGE,
} from '@/services/auth.service';
import type { EmailLookupLimiter } from '@/services/email-lookup-limiter.service';
import {
    InvalidSessionError,
    SessionService,
} from '@/services/session.service';
import { signingKey } from '@/services/signing-keys';
import { UserService } from '@/services/user.service';
import {
    AccessGroupEntity,
    AccountEntity,
    AffiliationGroupService,
    ApiKeyEntity,
    ApiKeyPrefix,
    GroupMembershipEntity,
    issueApiKey,
    MissionAccessViewEntity,
    MissionEntity,
    ProjectAccessViewEntity,
    ProjectEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import { AuthEventEntity } from '@kleinkram/backend-common/entities/auth/auth-event.entity';
import { SessionEntity } from '@kleinkram/backend-common/entities/auth/session.entity';
import {
    AccessGroupConfig,
    AccessGroupRights,
    CookieNames,
    KeyTypes,
    Providers,
    SessionKind,
    UserRole,
} from '@kleinkram/shared';
import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { database } from '../../utils/database-utilities';
import {
    createActionApiKey,
    setupDatabaseHooks,
} from '../../utils/test-helpers';

const GROUP_UUID = '00000000-aaaa-bbbb-cccc-000000000001';

const baseConfig: AccessGroupConfig = {
    emails: [{ email: 'leggedrobotics.com', access_groups: [GROUP_UUID] }],
    access_groups: [{ name: 'Internal', uuid: GROUP_UUID, rights: 10 }],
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

const jwtService = new JwtService({ secret: signingKey('access-token') });

const sessionServiceFor = (config: AccessGroupConfig): SessionService =>
    new SessionService(
        database.getRepository(SessionEntity),
        jwtService,
        configServiceFor(config),
        new AuthAuditService(database.getRepository(AuthEventEntity)),
    );

/** validates the access token of a new session as the API does */
const validateSessionAccessToken = async (
    config: AccessGroupConfig,
    user: UserEntity,
): Promise<unknown> => {
    const { session } = await sessionServiceFor(baseConfig).create(user, {
        kind: SessionKind.WEB,
    });
    return new JwtStrategy(sessionServiceFor(config)).validate({
        uuid: user.uuid,
        sid: session.uuid,
    });
};

const userServiceFor = (config: AccessGroupConfig): UserService =>
    new UserService(
        database.getRepository(UserEntity),
        database.getRepository(ProjectAccessViewEntity),
        database.getRepository(ApiKeyEntity),
        database.getRepository(MissionAccessViewEntity),
        {} as EmailLookupLimiter,
        configServiceFor(config),
    );

/** a personal key of `user` that works for a day; returns the plaintext */
const createPersonalKey = async (user: UserEntity): Promise<string> => {
    const keys = database.getRepository(ApiKeyEntity);
    const issued = issueApiKey(ApiKeyPrefix.PERSONAL);
    await keys.save(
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
    return issued.plaintext;
};

const googleProfile = (
    id: string,
    email: string,
    verified: boolean | string = true,
) => ({
    id,
    emails: [{ value: email, verified }],
    displayName: 'Test User',
    photos: [{ value: '' }],
});

const storedEmail = async (user: UserEntity): Promise<string | undefined> => {
    const stored = await database.getRepository(UserEntity).findOneOrFail({
        where: { uuid: user.uuid },
        select: { uuid: true, email: true },
    });
    return stored.email;
};

const userCount = (email: string) =>
    database.getRepository(UserEntity).count({ where: { email } });

describe('Restrict sign-in to internal users (allow_external_users)', () => {
    setupDatabaseHooks();

    let affiliationGroupService: AffiliationGroupService;

    const authServiceFor = (config: AccessGroupConfig): AuthService =>
        new AuthService(
            database.getRepository(AccountEntity),
            database.getRepository(UserEntity),
            affiliationGroupService,
            configServiceFor(config),
        );

    /** an existing user with a linked account, created without restriction */
    const createExistingUser = async (
        oauthID: string,
        email: string,
        provider = Providers.GOOGLE,
    ): Promise<UserEntity> =>
        createNewUser(
            baseConfig,
            database.getRepository(UserEntity),
            database.getRepository(AccountEntity),
            affiliationGroupService,
            { oauthID, provider, email, username: 'Existing', picture: '' },
        );

    beforeAll(() => {
        affiliationGroupService = new AffiliationGroupService(
            database.getRepository(AccessGroupEntity),
            database.getRepository(GroupMembershipEntity),
        );
    });

    beforeEach(async () => {
        await affiliationGroupService.upsertAccessGroups(baseConfig);
    });

    describe('new users', () => {
        test('should create a user with a verified email on an allowed domain', async () => {
            const user = await authServiceFor(
                restrictedConfig,
            ).validateAndCreateUserByGoogle(
                googleProfile('google-internal', 'alice@leggedrobotics.com'),
            );

            expect(user.uuid).toBeDefined();
            expect(await userCount('alice@leggedrobotics.com')).toBe(1);
        });

        test('should refuse a user with an email on another domain', async () => {
            await expect(
                authServiceFor(restrictedConfig).validateAndCreateUserByGoogle(
                    googleProfile('google-external', 'eve@gmail.com'),
                ),
            ).rejects.toThrow(EXTERNAL_LOGIN_REFUSED_MESSAGE);

            expect(await userCount('eve@gmail.com')).toBe(0);
        });

        test('should refuse a user whose email on an allowed domain is not verified', async () => {
            await expect(
                authServiceFor(restrictedConfig).validateAndCreateUserByGoogle(
                    googleProfile(
                        'google-unverified',
                        'mallory@leggedrobotics.com',
                        false,
                    ),
                ),
            ).rejects.toThrow(EXTERNAL_LOGIN_REFUSED_MESSAGE);

            expect(await userCount('mallory@leggedrobotics.com')).toBe(0);
        });

        test('should refuse a GitHub user without any verified email', async () => {
            await expect(
                authServiceFor(restrictedConfig).validateAndCreateUserByGitHub({
                    id: 'github-restricted-unverified',
                    displayName: 'Zed',
                    photos: [{ value: '' }],
                    emails: [
                        {
                            value: 'zed@leggedrobotics.com',
                            primary: true,
                            verified: false,
                        },
                    ],
                }),
            ).rejects.toThrow(EXTERNAL_LOGIN_REFUSED_MESSAGE);

            expect(await userCount('zed@leggedrobotics.com')).toBe(0);
        });

        test('should not match a domain that only ends with an allowed domain', async () => {
            await expect(
                authServiceFor(restrictedConfig).validateAndCreateUserByGoogle(
                    googleProfile(
                        'google-lookalike',
                        'eve@evil-leggedrobotics.com',
                    ),
                ),
            ).rejects.toThrow(EXTERNAL_LOGIN_REFUSED_MESSAGE);
        });

        test('should use a verified GitHub email on an allowed domain if the primary one is external', async () => {
            const user = await authServiceFor(
                restrictedConfig,
            ).validateAndCreateUserByGitHub({
                id: 'github-secondary',
                displayName: 'Bob',
                photos: [{ value: '' }],
                emails: [
                    { value: 'bob@gmail.com', primary: true, verified: true },
                    {
                        value: 'bob-unverified@leggedrobotics.com',
                        primary: false,
                        verified: false,
                    },
                    {
                        value: 'bob@leggedrobotics.com',
                        primary: false,
                        verified: true,
                    },
                ],
            });

            const stored = await database
                .getRepository(UserEntity)
                .findOneOrFail({
                    where: { uuid: user.uuid },
                    select: { uuid: true, email: true },
                });
            expect(stored.email).toBe('bob@leggedrobotics.com');
        });

        test('should refuse createNewUser for an email on another domain', async () => {
            await expect(
                createNewUser(
                    restrictedConfig,
                    database.getRepository(UserEntity),
                    database.getRepository(AccountEntity),
                    affiliationGroupService,
                    {
                        oauthID: 'direct-external',
                        provider: Providers.GOOGLE,
                        email: 'direct@gmail.com',
                        username: 'Direct',
                        picture: '',
                    },
                ),
            ).rejects.toThrow(EXTERNAL_LOGIN_REFUSED_MESSAGE);
        });
    });

    describe('existing users', () => {
        test('should let an existing user with an email on an allowed domain log in', async () => {
            const existing = await createExistingUser(
                'google-existing-internal',
                'carol@leggedrobotics.com',
            );

            const user = await authServiceFor(
                restrictedConfig,
            ).validateAndCreateUserByGoogle(
                googleProfile(
                    'google-existing-internal',
                    'carol@leggedrobotics.com',
                ),
            );

            expect(user.uuid).toBe(existing.uuid);
        });

        test('should refuse an existing user with an email on another domain', async () => {
            await createExistingUser(
                'google-existing-external',
                'dave@gmail.com',
            );

            await expect(
                authServiceFor(restrictedConfig).validateAndCreateUserByGoogle(
                    googleProfile('google-existing-external', 'dave@gmail.com'),
                ),
            ).rejects.toThrow(EXTERNAL_LOGIN_REFUSED_MESSAGE);
        });

        test('should refuse an existing admin with an email on another domain', async () => {
            const admin = await createExistingUser(
                'google-existing-admin',
                'admin@gmail.com',
            );
            await database
                .getRepository(UserEntity)
                .update({ uuid: admin.uuid }, { role: UserRole.ADMIN });

            await expect(
                authServiceFor(restrictedConfig).validateAndCreateUserByGoogle(
                    googleProfile('google-existing-admin', 'admin@gmail.com'),
                ),
            ).rejects.toThrow(EXTERNAL_LOGIN_REFUSED_MESSAGE);
        });

        test('should refuse an existing user whose provider no longer has a verified email on an allowed domain', async () => {
            await createExistingUser(
                'github-left-company',
                'frank@leggedrobotics.com',
                Providers.GITHUB,
            );

            // the work address was removed from the GitHub account
            await expect(
                authServiceFor(restrictedConfig).validateAndCreateUserByGitHub({
                    id: 'github-left-company',
                    displayName: 'Frank',
                    photos: [{ value: '' }],
                    emails: [
                        {
                            value: 'frank@gmail.com',
                            primary: true,
                            verified: true,
                        },
                    ],
                }),
            ).rejects.toThrow(EXTERNAL_LOGIN_REFUSED_MESSAGE);
        });

        test('should refuse to refresh the session of a user with an email on another domain', async () => {
            const user = await createExistingUser(
                'google-session-external',
                'grace@gmail.com',
            );
            const { tokens } = await sessionServiceFor(baseConfig).create(
                user,
                {
                    kind: SessionKind.WEB,
                },
            );

            await expect(
                sessionServiceFor(restrictedConfig).refresh(
                    tokens[CookieNames.REFRESH_TOKEN],
                    undefined,
                ),
            ).rejects.toThrow(InvalidSessionError);
        });

        test('should refresh the session of a user with an email on an allowed domain', async () => {
            const user = await createExistingUser(
                'google-session-internal',
                'heidi@leggedrobotics.com',
            );
            const { tokens } = await sessionServiceFor(baseConfig).create(
                user,
                {
                    kind: SessionKind.WEB,
                },
            );

            const result = await sessionServiceFor(restrictedConfig).refresh(
                tokens[CookieNames.REFRESH_TOKEN],
                undefined,
            );
            expect(result.session.userUuid).toBe(user.uuid);
        });

        test('should reject access tokens of a user with an email on another domain', async () => {
            const external = await createExistingUser(
                'google-token-external',
                'ivan@gmail.com',
            );
            const internal = await createExistingUser(
                'google-token-internal',
                'judy@leggedrobotics.com',
            );
            const externalSession = await sessionServiceFor(baseConfig).create(
                external,
                { kind: SessionKind.WEB },
            );
            const internalSession = await sessionServiceFor(baseConfig).create(
                internal,
                { kind: SessionKind.WEB },
            );

            const restricted = sessionServiceFor(restrictedConfig);
            expect(
                await restricted.findActiveForAccessToken({
                    uuid: external.uuid,
                    sid: externalSession.session.uuid,
                }),
            ).toBeNull();
            expect(
                await restricted.findActiveForAccessToken({
                    uuid: internal.uuid,
                    sid: internalSession.session.uuid,
                }),
            ).not.toBeNull();

            // unchanged without the restriction
            expect(
                await sessionServiceFor(baseConfig).findActiveForAccessToken({
                    uuid: external.uuid,
                    sid: externalSession.session.uuid,
                }),
            ).not.toBeNull();
        });
    });

    describe('access tokens', () => {
        test('should reject the access token of a user with an email on another domain', async () => {
            const user = await createExistingUser(
                'google-access-external',
                'kim@gmail.com',
            );

            await expect(
                validateSessionAccessToken(restrictedConfig, user),
            ).rejects.toThrow(UnauthorizedException);
        });

        test('should accept the access token of a user with an email on another domain without the restriction', async () => {
            const user = await createExistingUser(
                'google-access-external-unrestricted',
                'kim@gmail.com',
            );

            await expect(
                validateSessionAccessToken(baseConfig, user),
            ).resolves.toMatchObject({ user: { uuid: user.uuid } });
        });

        test('should accept the access token of a user with an email on an allowed domain', async () => {
            const user = await createExistingUser(
                'google-access-internal',
                'liam@leggedrobotics.com',
            );

            await expect(
                validateSessionAccessToken(restrictedConfig, user),
            ).resolves.toMatchObject({ user: { uuid: user.uuid } });
        });
    });

    describe('API keys', () => {
        test('should reject the personal key of a user with an email on another domain', async () => {
            const user = await createExistingUser(
                'google-key-external',
                'nina@gmail.com',
            );
            const key = await createPersonalKey(user);

            await expect(
                userServiceFor(restrictedConfig).findUserByAPIKey(key),
            ).rejects.toThrow(UnauthorizedException);
        });

        test('should accept the personal key of a user with an email on an allowed domain', async () => {
            const user = await createExistingUser(
                'google-key-internal',
                'olga@leggedrobotics.com',
            );
            const key = await createPersonalKey(user);

            await expect(
                userServiceFor(restrictedConfig).findUserByAPIKey(key),
            ).resolves.toMatchObject({ user: { uuid: user.uuid } });
        });

        test('if external users are allowed, should accept the personal key of a user with an email on another domain', async () => {
            const user = await createExistingUser(
                'google-key-unrestricted',
                'paul@gmail.com',
            );
            const key = await createPersonalKey(user);

            await expect(
                userServiceFor(baseConfig).findUserByAPIKey(key),
            ).resolves.toMatchObject({ user: { uuid: user.uuid } });
        });

        test('should accept the action key of a user with an email on another domain', async () => {
            const user = await createExistingUser(
                'google-key-action',
                'quinn@gmail.com',
            );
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

            await expect(
                userServiceFor(restrictedConfig).findUserByAPIKey(key.apikey),
            ).resolves.toMatchObject({ user: { uuid: user.uuid } });
        });
    });

    describe('without allow_external_users', () => {
        test('should create a user with an email on another domain', async () => {
            const user = await authServiceFor(
                baseConfig,
            ).validateAndCreateUserByGoogle(
                googleProfile('google-unrestricted', 'oscar@gmail.com'),
            );

            expect(user.uuid).toBeDefined();
            expect(await userCount('oscar@gmail.com')).toBe(1);
        });

        test('should use the primary GitHub email if it is verified', async () => {
            const user = await authServiceFor(
                baseConfig,
            ).validateAndCreateUserByGitHub({
                id: 'github-unrestricted',
                displayName: 'Peggy',
                photos: [{ value: '' }],
                emails: [
                    {
                        value: 'peggy@leggedrobotics.com',
                        primary: false,
                        verified: true,
                    },
                    {
                        value: 'peggy@gmail.com',
                        primary: true,
                        verified: true,
                    },
                ],
            });

            expect(await storedEmail(user)).toBe('peggy@gmail.com');
        });

        test('should use a verified GitHub email if the primary one is not verified', async () => {
            const user = await authServiceFor(
                baseConfig,
            ).validateAndCreateUserByGitHub({
                id: 'github-unverified-primary',
                displayName: 'Rupert',
                photos: [{ value: '' }],
                emails: [
                    {
                        value: 'rupert@leggedrobotics.com',
                        primary: true,
                        verified: false,
                    },
                    {
                        value: 'rupert@gmail.com',
                        primary: false,
                        verified: true,
                    },
                ],
            });

            expect(await storedEmail(user)).toBe('rupert@gmail.com');
        });

        test('should accept a verified flag sent as the string "true"', async () => {
            const user = await authServiceFor(
                baseConfig,
            ).validateAndCreateUserByGoogle(
                googleProfile(
                    'google-string-verified',
                    'sybil@gmail.com',
                    'true',
                ),
            );

            expect(await storedEmail(user)).toBe('sybil@gmail.com');
        });

        test('should refuse a user without a verified email', async () => {
            await expect(
                authServiceFor(baseConfig).validateAndCreateUserByGoogle(
                    googleProfile(
                        'google-no-verified',
                        'victor@gmail.com',
                        false,
                    ),
                ),
            ).rejects.toThrow(UNVERIFIED_EMAIL_MESSAGE);

            expect(await userCount('victor@gmail.com')).toBe(0);
        });

        test('should not add a user to the affiliation groups of an unverified email', async () => {
            const user = await authServiceFor(
                baseConfig,
            ).validateAndCreateUserByGitHub({
                id: 'github-unverified-affiliation',
                displayName: 'Walter',
                photos: [{ value: '' }],
                emails: [
                    {
                        value: 'walter@leggedrobotics.com',
                        primary: true,
                        verified: false,
                    },
                    {
                        value: 'walter@gmail.com',
                        primary: false,
                        verified: true,
                    },
                ],
            });

            const memberships = await database
                .getRepository(GroupMembershipEntity)
                .count({
                    where: {
                        user: { uuid: user.uuid },
                        accessGroup: { uuid: GROUP_UUID },
                    },
                });
            expect(memberships).toBe(0);
        });

        test('should not link an unverified email to an existing user without an account', async () => {
            const userRepository = database.getRepository(UserEntity);
            const existing = await userRepository.save(
                userRepository.create({
                    email: 'xena@leggedrobotics.com',
                    name: 'Xena',
                }),
            );

            const user = await authServiceFor(
                baseConfig,
            ).validateAndCreateUserByGitHub({
                id: 'github-unverified-link',
                displayName: 'Mallory',
                photos: [{ value: '' }],
                emails: [
                    {
                        value: 'xena@leggedrobotics.com',
                        primary: true,
                        verified: false,
                    },
                    {
                        value: 'mallory@gmail.com',
                        primary: false,
                        verified: true,
                    },
                ],
            });

            expect(user.uuid).not.toBe(existing.uuid);
            expect(
                await database
                    .getRepository(AccountEntity)
                    .count({ where: { user: { uuid: existing.uuid } } }),
            ).toBe(0);
        });

        test('should refuse an existing user whose provider no longer reports a verified email', async () => {
            await createExistingUser(
                'github-unverified-returning',
                'yara@gmail.com',
                Providers.GITHUB,
            );

            await expect(
                authServiceFor(baseConfig).validateAndCreateUserByGitHub({
                    id: 'github-unverified-returning',
                    displayName: 'Yara',
                    photos: [{ value: '' }],
                    emails: [
                        {
                            value: 'yara@leggedrobotics.com',
                            primary: true,
                            verified: false,
                        },
                    ],
                }),
            ).rejects.toThrow(UNVERIFIED_EMAIL_MESSAGE);
        });

        test('should refuse an existing user whose stored email the provider does not verify', async () => {
            await createExistingUser(
                'github-stored-unverified',
                'olga@leggedrobotics.com',
                Providers.GITHUB,
            );

            await expect(
                authServiceFor(baseConfig).validateAndCreateUserByGitHub({
                    id: 'github-stored-unverified',
                    displayName: 'Olga',
                    photos: [{ value: '' }],
                    emails: [
                        {
                            value: 'olga@leggedrobotics.com',
                            primary: true,
                            verified: false,
                        },
                        {
                            value: 'olga@gmail.com',
                            primary: false,
                            verified: true,
                        },
                    ],
                }),
            ).rejects.toThrow(STORED_EMAIL_UNVERIFIED_MESSAGE);
        });

        test('should let an existing user log in whose stored email is a verified secondary address', async () => {
            const existing = await createExistingUser(
                'github-stored-secondary',
                'pablo@leggedrobotics.com',
                Providers.GITHUB,
            );

            const user = await authServiceFor(
                baseConfig,
            ).validateAndCreateUserByGitHub({
                id: 'github-stored-secondary',
                displayName: 'Pablo',
                photos: [{ value: '' }],
                emails: [
                    { value: 'pablo@gmail.com', primary: true, verified: true },
                    {
                        value: 'pablo@leggedrobotics.com',
                        primary: false,
                        verified: true,
                    },
                ],
            });

            expect(user.uuid).toBe(existing.uuid);
        });

        test('should match the stored email of an existing user regardless of case', async () => {
            const existing = await createExistingUser(
                'google-stored-case',
                'quinn@leggedrobotics.com',
            );

            const user = await authServiceFor(
                baseConfig,
            ).validateAndCreateUserByGoogle(
                googleProfile('google-stored-case', 'Quinn@LeggedRobotics.com'),
            );

            expect(user.uuid).toBe(existing.uuid);
        });

        test('should not add an existing user to the affiliation groups of another verified address', async () => {
            const existing = await createExistingUser(
                'github-other-verified',
                'uma@gmail.com',
                Providers.GITHUB,
            );

            await authServiceFor(baseConfig).validateAndCreateUserByGitHub({
                id: 'github-other-verified',
                displayName: 'Uma',
                photos: [{ value: '' }],
                emails: [
                    {
                        value: 'uma@leggedrobotics.com',
                        primary: true,
                        verified: true,
                    },
                    { value: 'uma@gmail.com', primary: false, verified: true },
                ],
            });

            const memberships = await database
                .getRepository(GroupMembershipEntity)
                .count({
                    where: {
                        user: { uuid: existing.uuid },
                        accessGroup: { uuid: GROUP_UUID },
                    },
                });
            expect(memberships).toBe(0);
        });

        test('should refuse an address without a verified flag', async () => {
            await expect(
                authServiceFor(baseConfig).validateAndCreateUserByGitHub({
                    id: 'github-no-flag',
                    displayName: 'Vera',
                    photos: [{ value: '' }],
                    emails: [{ value: 'vera@gmail.com', primary: true }],
                }),
            ).rejects.toThrow(UNVERIFIED_EMAIL_MESSAGE);
        });

        test('should let an existing user with an email on another domain log in', async () => {
            const existing = await createExistingUser(
                'google-unrestricted-existing',
                'trent@gmail.com',
            );

            const user = await authServiceFor(
                baseConfig,
            ).validateAndCreateUserByGoogle(
                googleProfile(
                    'google-unrestricted-existing',
                    'trent@gmail.com',
                ),
            );
            expect(user.uuid).toBe(existing.uuid);
        });
    });
});
