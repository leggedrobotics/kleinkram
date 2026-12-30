import {
    AuthService,
    EXTERNAL_LOGIN_REFUSED_MESSAGE,
    UNVERIFIED_EMAIL_MESSAGE,
} from '@/services/auth.service';
import { oidcAccountId, OidcProfile } from '@/services/oidc';
import {
    AccessGroupEntity,
    AccountEntity,
    AffiliationGroupService,
    GroupMembershipEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import { AccessGroupConfig, Providers } from '@kleinkram/shared';
import { ConfigService } from '@nestjs/config';
import { database } from '../../utils/database-utilities';
import { setupDatabaseHooks } from '../../utils/test-helpers';

const ISSUER = 'https://idp.roboticscorp.com/realms/staff';
const OTHER_ISSUER = 'https://idp.example.com';
const DOMAIN_GROUP = '00000000-aaaa-bbbb-cccc-0000000000c3';
const WORKSPACE_GROUP = '00000000-aaaa-bbbb-cccc-0000000000d4';

const accessGroups = [
    { name: 'RoboticsCorp', uuid: DOMAIN_GROUP, rights: 10 },
    { name: 'RoboticsCorp Workspace', uuid: WORKSPACE_GROUP, rights: 10 },
];

const config: AccessGroupConfig = {
    emails: [{ email: 'roboticscorp.com', access_groups: [DOMAIN_GROUP] }],
    access_groups: accessGroups,
};

const restrictedConfig: AccessGroupConfig = {
    ...config,
    allow_external_users: false,
};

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

const configServiceFor = (value: AccessGroupConfig): ConfigService =>
    ({
        get: (key: string) => (key === 'accessConfig' ? value : undefined),
    }) as unknown as ConfigService;

const oidcProfile = (
    subject: string,
    email: string,
    overrides: Partial<OidcProfile> = {},
): OidcProfile => ({
    oauthID: oidcAccountId(ISSUER, subject),
    email,
    emailVerified: true,
    name: 'Test User',
    picture: '',
    ...overrides,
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
                uuid === DOMAIN_GROUP || uuid === WORKSPACE_GROUP,
        );
};

describe('OIDC Login', () => {
    setupDatabaseHooks();

    let affiliationGroupService: AffiliationGroupService;

    const authServiceFor = (value: AccessGroupConfig): AuthService =>
        new AuthService(
            database.getRepository(AccountEntity),
            database.getRepository(UserEntity),
            affiliationGroupService,
            configServiceFor(value),
        );

    beforeAll(() => {
        affiliationGroupService = new AffiliationGroupService(
            database.getRepository(AccessGroupEntity),
            database.getRepository(GroupMembershipEntity),
        );
    });

    beforeEach(async () => {
        await affiliationGroupService.upsertAccessGroups({
            ...config,
            emails: [...config.emails, ...workspaceConfig.emails],
        });
    });

    test('should create a user with an OIDC account on the first login', async () => {
        const user = await authServiceFor(config).validateAndCreateUserByOidc(
            oidcProfile('alice', 'alice@roboticscorp.com'),
        );

        const account = await database
            .getRepository(AccountEntity)
            .findOneOrFail({ where: { user: { uuid: user.uuid } } });
        expect(account.provider).toBe(Providers.OIDC);
        expect(account.oauthID).toBe(oidcAccountId(ISSUER, 'alice'));
        expect(user.email).toBe('alice@roboticscorp.com');
        expect(await groupUuidsOf(user.uuid)).toEqual([DOMAIN_GROUP]);
    });

    test('should sign in the same user on the next login', async () => {
        const service = authServiceFor(config);
        const first = await service.validateAndCreateUserByOidc(
            oidcProfile('alice', 'alice@roboticscorp.com'),
        );
        const second = await service.validateAndCreateUserByOidc(
            oidcProfile('alice', 'alice@roboticscorp.com'),
        );

        expect(second.uuid).toBe(first.uuid);
    });

    test('if the account has no user, should refuse the login', async () => {
        const { oauthID } = oidcProfile('orphan', 'orphan@leggedrobotics.com');
        await database.getRepository(AccountEntity).save({
            oauthID,
            provider: Providers.OIDC,
        });

        await expect(
            authServiceFor(config).validateAndCreateUserByOidc(
                oidcProfile('orphan', 'orphan@leggedrobotics.com'),
            ),
        ).rejects.toThrow('Account exists but has no linked user!');
    });

    test('if the provider did not verify the email, should refuse the login and create no user', async () => {
        await expect(
            authServiceFor(config).validateAndCreateUserByOidc(
                oidcProfile('bob', 'bob@roboticscorp.com', {
                    emailVerified: false,
                }),
            ),
        ).rejects.toThrow(UNVERIFIED_EMAIL_MESSAGE);

        expect(
            await database
                .getRepository(UserEntity)
                .findOne({ where: { email: 'bob@roboticscorp.com' } }),
        ).toBeNull();
    });

    test('if the same subject logs in at another issuer, should not sign in the user of the first issuer', async () => {
        const service = authServiceFor(config);
        const alice = await service.validateAndCreateUserByOidc(
            oidcProfile('shared-subject', 'alice@roboticscorp.com'),
        );

        const other = await service.validateAndCreateUserByOidc({
            ...oidcProfile('shared-subject', 'mallory@example.com'),
            oauthID: oidcAccountId(OTHER_ISSUER, 'shared-subject'),
        });

        expect(other.uuid).not.toBe(alice.uuid);
        expect(other.email).toBe('mallory@example.com');
    });

    test('if the email belongs to a user with another account, should refuse the login', async () => {
        const service = authServiceFor(config);
        await service.validateAndCreateUserByOidc(
            oidcProfile('alice', 'alice@roboticscorp.com'),
        );

        await expect(
            service.validateAndCreateUserByOidc({
                ...oidcProfile('alice', 'alice@roboticscorp.com'),
                oauthID: oidcAccountId(OTHER_ISSUER, 'alice'),
            }),
        ).rejects.toThrow('User already exists and has a linked account');
    });

    test('if the instance is restricted to internal users, should admit a verified email on an allowed domain', async () => {
        const user = await authServiceFor(
            restrictedConfig,
        ).validateAndCreateUserByOidc(
            oidcProfile('carol', 'carol@roboticscorp.com'),
        );

        expect(user.email).toBe('carol@roboticscorp.com');
    });

    test('if the instance is restricted to internal users, should refuse an external email', async () => {
        await expect(
            authServiceFor(restrictedConfig).validateAndCreateUserByOidc(
                oidcProfile('dave', 'dave@example.com'),
            ),
        ).rejects.toThrow(EXTERNAL_LOGIN_REFUSED_MESSAGE);
    });

    test('if an entry requires a Google hosted domain, an OIDC login should not join its groups', async () => {
        const user = await authServiceFor(
            workspaceConfig,
        ).validateAndCreateUserByOidc(
            oidcProfile('erin', 'erin@roboticscorp.com'),
        );

        expect(await groupUuidsOf(user.uuid)).toEqual([]);
    });
});
