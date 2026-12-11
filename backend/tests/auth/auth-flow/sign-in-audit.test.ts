import { AuthAuditService } from '@/services/auth-audit.service';
import { AuthService } from '@/services/auth.service';
import type { DeviceAuthorizationDto } from '@kleinkram/api-dto';
import {
    AccessGroupEntity,
    AccountEntity,
    AffiliationGroupService,
    AuthEventEntity,
    GroupMembershipEntity,
    loadAccessConfig,
    UserEntity,
} from '@kleinkram/backend-common';
import {
    AccessGroupConfig,
    AuditArea,
    AuthEventType,
    CookieNames,
    Providers,
    SessionKind,
    SignInFailureReason,
    UserRole,
} from '@kleinkram/shared';
import { ConfigService } from '@nestjs/config';
import { getAuthHeaders } from '../../utils/api-calls';
import {
    database,
    DEV_ACCESS_CONFIG_PATH,
    getUserFromDatabase,
    mockDatabaseUser,
} from '../../utils/database-utilities';
import { setupDatabaseHooks } from '../../utils/test-helpers';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../utilities';

/** fake-oauth hands out `fake-auth-code-<user id>`; user 2 is internal-user@leggedrobotics.com */
const CODE = 'fake-auth-code-2';
const EMAIL = 'internal-user@leggedrobotics.com';

const FIREFOX =
    'Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0';
const CHROME_MAC =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';

// eslint-disable-next-line @typescript-eslint/naming-convention
const JSON_HEADERS = { 'Content-Type': 'application/json' };

const cookiePairs = (response: Response): string[] =>
    response.headers
        .getSetCookie()
        .map((cookie) => cookie.split(';')[0] ?? '')
        .filter((pair) => !pair.endsWith('='));

/** signs in through fake-oauth like a browser; returns the session cookies */
const signIn = async (userAgent = FIREFOX): Promise<string> => {
    const start = await fetch(`${DEFAULT_URL}/auth/fake-oauth`, {
        redirect: 'manual',
        headers: { 'user-agent': userAgent },
    });
    const state =
        new URL(start.headers.get('location') ?? '').searchParams.get(
            'state',
        ) ?? '';
    const callback = await fetch(
        `${DEFAULT_URL}/auth/fake-oauth/callback?${new URLSearchParams({ code: CODE, state }).toString()}`,
        {
            redirect: 'manual',
            headers: {
                cookie: cookiePairs(start).join('; '),
                'user-agent': userAgent,
            },
        },
    );
    expect(callback.headers.get('location') ?? '').toContain('/landing');
    return cookiePairs(callback).join('; ');
};

const events = (type?: AuthEventType): Promise<AuthEventEntity[]> =>
    database.getRepository(AuthEventEntity).find({
        where: type === undefined ? {} : { type },
        order: { createdAt: 'ASC' },
    });

/** no token, code, state or cookie may end up in an audit row */
const expectNoSecrets = (event: AuthEventEntity, secrets: string[]): void => {
    const stored = JSON.stringify(event);
    for (const secret of secrets.filter((value) => value.length > 0)) {
        expect(stored).not.toContain(secret);
    }
    expect(stored).not.toMatch(/ks1\.|eyJ|fake-auth-code/);
};

const startDeviceLogin = async (): Promise<DeviceAuthorizationDto> => {
    const response = await fetch(`${DEFAULT_URL}/cli/device`, {
        method: 'POST',
        headers: { ...getAuthHeaders(), ...JSON_HEADERS },
        body: JSON.stringify({
            hostname: 'anymal-d-042',
            platform: 'Linux x86_64',
            cliVersion: '0.67.0',
        }),
    });
    return (await response.json()) as DeviceAuthorizationDto;
};

const decide = async (
    user: UserEntity,
    userCode: string,
    decision: 'approve' | 'deny',
): Promise<void> => {
    const response = await fetch(
        `${DEFAULT_URL}/cli/device/${userCode}/${decision}`,
        { method: 'POST', headers: getAuthHeaders(user) },
    );
    expect(response.status).toBe(200);
};

const deviceUser = async (): Promise<UserEntity> =>
    getUserFromDatabase(
        await mockDatabaseUser(
            'device-audit@leggedrobotics.com',
            'Device Audit User',
            UserRole.USER,
        ),
    );

describe('Sign-in Audit', () => {
    setupDatabaseHooks();

    beforeEach(async () => {
        const affiliationGroupService = new AffiliationGroupService(
            database.getRepository(AccessGroupEntity),
            database.getRepository(GroupMembershipEntity),
        );
        await affiliationGroupService.upsertAccessGroups(
            loadAccessConfig(DEV_ACCESS_CONFIG_PATH),
        );
        await affiliationGroupService.createPublicAccessGroup();
    });

    test('should record a successful sign-in with provider, client and new account', async () => {
        const cookies = await signIn();

        const [event] = await events(AuthEventType.SIGN_IN_SUCCEEDED);
        const user = await database
            .getRepository(UserEntity)
            .findOneByOrFail({ email: EMAIL });
        expect(event.actorUuid).toBe(user.uuid);
        expect(event.userUuid).toBe(user.uuid);
        expect(event.identity).toBe(EMAIL);
        expect(event.details).toMatchObject({
            method: Providers.FakeOAuth,
            client: SessionKind.WEB,
            device: 'Firefox on Linux',
            newAccount: true,
            newDevice: false,
            userAgent: FIREFOX,
        });
        expect(typeof event.details.sessionUuid).toBe('string');
        expectNoSecrets(event, cookies.split(/[;=]\s*/));
    });

    test('if the account signed in before from another device, should mark the device as new', async () => {
        await signIn(FIREFOX);
        await signIn(FIREFOX);
        await signIn(CHROME_MAC);

        const signIns = await events(AuthEventType.SIGN_IN_SUCCEEDED);
        expect(
            signIns.map((event): unknown[] => [
                event.details.newAccount,
                event.details.newDevice,
            ]),
        ).toEqual([
            [true, false],
            [false, false],
            [false, true],
        ]);
    });

    test('if the callback was not started in this browser, should record a failure with its reason', async () => {
        const response = await fetch(
            `${DEFAULT_URL}/auth/fake-oauth/callback?code=${CODE}&state=made-up`,
            { redirect: 'manual' },
        );
        expect(response.status).toBe(302);

        const [event] = await events(AuthEventType.SIGN_IN_FAILED);
        expect(event.actorUuid).toBeNull();
        expect(event.userUuid).toBeNull();
        expect(event.details).toMatchObject({
            method: Providers.FakeOAuth,
            reason: SignInFailureReason.LOGIN_NOT_STARTED,
        });
        expectNoSecrets(event, ['made-up']);
    });

    test('if the user cancels at the provider, should record a denied sign-in', async () => {
        await fetch(
            `${DEFAULT_URL}/auth/fake-oauth/callback?error=access_denied&state=anything`,
            { redirect: 'manual' },
        );

        const [event] = await events(AuthEventType.SIGN_IN_FAILED);
        expect(event.details.reason).toBe(SignInFailureReason.PROVIDER_DENIED);
    });

    test('should not record token refreshes', async () => {
        const cookies = await signIn();
        const refresh = await fetch(`${DEFAULT_URL}/auth/refresh-token`, {
            method: 'POST',
            headers: { ...getAuthHeaders(), cookie: cookies },
        });
        expect(refresh.status).toBe(200);

        expect(await events()).toHaveLength(1);
    });

    test('should record a sign-out', async () => {
        const cookies = await signIn();

        const response = await fetch(`${DEFAULT_URL}/auth/logout`, {
            method: 'POST',
            headers: { ...getAuthHeaders(), cookie: cookies },
        });
        expect(response.status).toBe(200);

        const [signedIn] = await events(AuthEventType.SIGN_IN_SUCCEEDED);
        const [signedOut] = await events(AuthEventType.SIGNED_OUT);
        expect(signedOut.actorUuid).toBe(signedIn.actorUuid);
        expect(signedOut.details.sessionUuid).toBe(
            signedIn.details.sessionUuid,
        );
        expectNoSecrets(signedOut, cookies.split(/[;=]\s*/));
    });

    test('if an admin signs a user out everywhere, should record the admin and the user', async () => {
        const { user: admin } = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        );
        const { user } = await generateAndFetchDatabaseUser('internal', 'user');

        const response = await fetch(
            `${DEFAULT_URL}/users/${user.uuid}/sessions/revoke`,
            { method: 'POST', headers: getAuthHeaders(admin) },
        );
        expect(response.status).toBe(200);

        const [event] = await events(AuthEventType.SESSIONS_REVOKED);
        expect(event.actorUuid).toBe(admin.uuid);
        expect(event.userUuid).toBe(user.uuid);
        expect(event.details).toMatchObject({ reason: 'admin', count: 1 });
    });

    describe('CLI device authorization', () => {
        test('should record the approval and the sign-in of the CLI', async () => {
            const user = await deviceUser();
            const login = await startDeviceLogin();

            await decide(user, login.userCode, 'approve');
            const poll = await fetch(`${DEFAULT_URL}/cli/device/token`, {
                method: 'POST',
                headers: { ...getAuthHeaders(), ...JSON_HEADERS },
                body: JSON.stringify({ deviceCode: login.deviceCode }),
            });
            const tokens = (await poll.json()) as {
                authToken: string;
                refreshToken: string;
            };

            const [approved] = await events(
                AuthEventType.DEVICE_AUTHORIZATION_APPROVED,
            );
            expect(approved.actorUuid).toBe(user.uuid);
            expect(approved.details).toMatchObject({
                hostname: 'anymal-d-042',
                cliVersion: '0.67.0',
            });
            const [signedIn] = await events(AuthEventType.SIGN_IN_SUCCEEDED);
            expect(signedIn.userUuid).toBe(user.uuid);
            expect(signedIn.details).toMatchObject({
                method: 'device-authorization',
                client: SessionKind.CLI,
                device: 'anymal-d-042',
            });
            for (const event of await events()) {
                expectNoSecrets(event, [
                    login.deviceCode,
                    login.userCode,
                    tokens.authToken,
                    tokens.refreshToken,
                ]);
            }
        });

        test('should record a denied CLI login', async () => {
            const user = await deviceUser();
            const login = await startDeviceLogin();

            await decide(user, login.userCode, 'deny');

            const [denied] = await events(
                AuthEventType.DEVICE_AUTHORIZATION_DENIED,
            );
            expect(denied.actorUuid).toBe(user.uuid);
            expect(denied.details.hostname).toBe('anymal-d-042');
            expect(await events(AuthEventType.SIGN_IN_SUCCEEDED)).toHaveLength(
                0,
            );
        });
    });

    test('if the domain is not allowed, should record the attempted email and the reason', async () => {
        const config: AccessGroupConfig = {
            emails: [],
            access_groups: [],
            allow_external_users: false,
        };
        const authService = new AuthService(
            database.getRepository(AccountEntity),
            database.getRepository(UserEntity),
            new AffiliationGroupService(
                database.getRepository(AccessGroupEntity),
                database.getRepository(GroupMembershipEntity),
            ),
            {
                get: () => config,
                getOrThrow: () => config,
            } as unknown as ConfigService,
        );
        const audit = new AuthAuditService(
            database.getRepository(AuthEventEntity),
        );

        let refusal: unknown;
        await authService
            .validateAndCreateUserByGoogle({
                id: 'google-subject-1',
                emails: [{ value: 'someone@example.com', verified: true }],
                displayName: 'Someone',
                photos: [],
            })
            .catch((error: unknown) => {
                refusal = error;
            });
        await audit.recordSignInFailure(Providers.GOOGLE, refusal, {
            ip: '203.0.113.7',
        });

        const [event] = await events(AuthEventType.SIGN_IN_FAILED);
        expect(event.identity).toBe('someone@example.com');
        expect(event.details).toMatchObject({
            method: Providers.GOOGLE,
            reason: SignInFailureReason.DOMAIN_NOT_ALLOWED,
            subject: 'google-subject-1',
            ip: '203.0.113.7',
        });
    });

    test('should list sign-ins in the system audit log under their own area', async () => {
        await signIn();
        const { user: admin } = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        );

        const response = await fetch(
            `${DEFAULT_URL}/system/audit-log?area=${AuditArea.SIGN_IN}&search=${encodeURIComponent(EMAIL.split('@')[0] ?? '')}`,
            { headers: getAuthHeaders(admin) },
        );
        expect(response.status).toBe(200);
        const { data } = (await response.json()) as {
            data: { area: string; type: string; target: { kind: string } }[];
        };
        expect(data).toEqual([
            expect.objectContaining({
                area: AuditArea.SIGN_IN,
                type: AuthEventType.SIGN_IN_SUCCEEDED,
                // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
                target: expect.objectContaining({ kind: 'user' }),
            }),
        ]);
    });

    test('should list a user their own sign-ins', async () => {
        const cookies = await signIn();
        const accessToken =
            cookies
                .split('; ')
                .find((pair) => pair.startsWith(`${CookieNames.AUTH_TOKEN}=`))
                ?.split('=')[1] ?? '';

        const response = await fetch(`${DEFAULT_URL}/users/me/sign-ins`, {
            headers: {
                ...getAuthHeaders(),
                cookie: `${CookieNames.AUTH_TOKEN}=${accessToken}`,
            },
        });
        expect(response.status).toBe(200);
        const { events: own } = (await response.json()) as {
            events: { type: string; method: string; device: string }[];
        };
        expect(own).toEqual([
            expect.objectContaining({
                type: AuthEventType.SIGN_IN_SUCCEEDED,
                method: Providers.FakeOAuth,
                device: 'Firefox on Linux',
            }),
        ]);
    });

    test('if a session was signed out, should list it without a failure reason', async () => {
        const { user } = await generateAndFetchDatabaseUser('internal', 'user');
        const revoke = await fetch(
            `${DEFAULT_URL}/users/me/sessions/revoke-others`,
            { method: 'POST', headers: getAuthHeaders(user) },
        );
        expect(revoke.status).toBe(200);

        const response = await fetch(`${DEFAULT_URL}/users/me/sign-ins`, {
            headers: getAuthHeaders(user),
        });
        expect(response.status).toBe(200);
        const { events: own } = (await response.json()) as {
            events: { type: string; reason?: string }[];
        };
        expect(own).toHaveLength(1);
        expect(own[0]?.type).toBe(AuthEventType.SESSIONS_REVOKED);
        expect(own[0]).not.toHaveProperty('reason');
    });
});
