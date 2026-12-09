import {
    discoverProvider,
    OIDC_LOGIN_CANCELED_MESSAGE,
    OidcAuthGuard,
    OidcLoginService,
    oidcSettingsFromEnvironment,
    OidcStrategy,
} from '@/endpoints/auth/oidc.strategy';
import { AuthService } from '@/services/auth.service';
import { OAuthLoginStateService } from '@/services/oauth-login-state.service';
import {
    OIDC_LOGIN_FAILED_MESSAGE,
    oidcAccountId,
    OidcConfigurationError,
    OidcProfile,
    OidcProviderMetadata,
    OidcSettings,
    TokenEndpointAuthMethod,
} from '@/services/oidc';
import { AuthFlowException } from '@/types/auth-flow-exception';
import { UserEntity } from '@kleinkram/backend-common/entities/user/user.entity';
import { NotFoundException } from '@nestjs/common';
import type { Request } from 'express';
import {
    createServer,
    IncomingMessage,
    Server,
    ServerResponse,
} from 'node:http';
import { AddressInfo } from 'node:net';
import type { StateStore } from 'passport-oauth2';

/**
 * The OIDC strategy against a provider on the loopback interface: discovery,
 * token exchange with PKCE, ID token and userinfo, as on a real login.
 */

// characters that RFC 6749 appendix B encodes in the Basic credentials
const CLIENT_ID = '2598@kleinkram';
const CLIENT_SECRET = 'se:cret+/ x';
const CODE = 'authorization-code';
const VERIFIER = 'pkce-code-verifier';

const base64url = (value: unknown): string =>
    Buffer.from(JSON.stringify(value)).toString('base64url');

interface ProviderBehavior {
    /** the client authentication the provider expects */
    clientAuthentication: TokenEndpointAuthMethod;
    idTokenClaims: Record<string, unknown>;
    userinfo: Record<string, unknown>;
    userinfoContentType: string;
    discoveryIssuer?: string;
}

const respond = (
    response: ServerResponse,
    body: unknown,
    contentType = 'application/json',
    status = 200,
): void => {
    response.writeHead(status, { 'Content-Type': contentType });
    response.end(JSON.stringify(body));
};

const formUrlDecode = (value: string): string =>
    decodeURIComponent(value.replaceAll('+', ' '));

/** the client a token request authenticates as, checked as a strict server does */
const authenticatedClient = (
    request: IncomingMessage,
    form: URLSearchParams,
): string | { method: TokenEndpointAuthMethod; id: string; secret: string } => {
    const header = request.headers.authorization;
    const inForm = form.has('client_secret');
    // RFC 6749 section 2.3: one authentication method per request
    if (header !== undefined && inForm) return 'invalid_request';
    if (header?.startsWith('Basic ')) {
        const decoded = Buffer.from(header.slice(6), 'base64').toString();
        const colon = decoded.indexOf(':');
        return {
            method: 'client_secret_basic',
            id: formUrlDecode(decoded.slice(0, colon)),
            secret: formUrlDecode(decoded.slice(colon + 1)),
        };
    }
    if (inForm) {
        return {
            method: 'client_secret_post',
            id: form.get('client_id') ?? '',
            secret: form.get('client_secret') ?? '',
        };
    }
    return 'invalid_client';
};

describe('OIDC Strategy', () => {
    let server: Server;
    let issuer: string;
    let behavior: ProviderBehavior;
    /** the form and Authorization header of the last token request */
    let tokenRequest: URLSearchParams | undefined;
    let tokenAuthorization: string | undefined;

    const handle = (request: IncomingMessage, response: ServerResponse) => {
        const chunks: Buffer[] = [];
        request.on('data', (chunk: Buffer) => {
            chunks.push(chunk);
        });
        request.on('end', () => {
            if (request.url === '/.well-known/openid-configuration') {
                respond(response, {
                    issuer: behavior.discoveryIssuer ?? issuer,
                    authorization_endpoint: `${issuer}/authorize`,
                    token_endpoint: `${issuer}/token`,
                    userinfo_endpoint: `${issuer}/userinfo`,
                    response_types_supported: ['code'],
                    code_challenge_methods_supported: ['S256'],
                    token_endpoint_auth_methods_supported: [
                        'client_secret_basic',
                        'client_secret_post',
                    ],
                });
                return;
            }
            if (request.url === '/token') {
                tokenRequest = new URLSearchParams(
                    Buffer.concat(chunks).toString(),
                );
                tokenAuthorization = request.headers.authorization;
                const client = authenticatedClient(request, tokenRequest);
                if (typeof client === 'string') {
                    respond(response, { error: client }, undefined, 400);
                    return;
                }
                if (
                    client.method !== behavior.clientAuthentication ||
                    client.id !== CLIENT_ID ||
                    client.secret !== CLIENT_SECRET
                ) {
                    respond(
                        response,
                        { error: 'invalid_client' },
                        undefined,
                        401,
                    );
                    return;
                }
                const claims = {
                    iss: issuer,
                    aud: CLIENT_ID,
                    sub: 'user-1',
                    exp: Math.floor(Date.now() / 1000) + 300,
                    ...behavior.idTokenClaims,
                };
                respond(response, {
                    access_token: 'access-token',
                    token_type: 'Bearer',
                    id_token: `${base64url({ alg: 'RS256' })}.${base64url(claims)}.sig`,
                });
                return;
            }
            if (
                request.url === '/userinfo' &&
                request.headers.authorization === 'Bearer access-token'
            ) {
                respond(
                    response,
                    behavior.userinfo,
                    behavior.userinfoContentType,
                );
                return;
            }
            response.writeHead(404).end();
        });
    };

    beforeAll(async () => {
        server = createServer(handle);
        await new Promise<void>((resolve) => {
            server.listen(0, '127.0.0.1', resolve);
        });
        issuer = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
    });

    afterAll(async () => {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
    });

    beforeEach(() => {
        tokenRequest = undefined;
        tokenAuthorization = undefined;
        behavior = {
            clientAuthentication: 'client_secret_basic',
            idTokenClaims: {},
            userinfo: {
                sub: 'user-1',
                email: 'alice@roboticscorp.com',
                email_verified: true,
                name: 'Alice',
            },
            userinfoContentType: 'application/json',
        };
    });

    /** a state store that accepts the callback, as after a started login */
    const acceptingStore = {
        store: (
            _request: unknown,
            _verifier: string,
            _state: unknown,
            _meta: unknown,
            callback: (error: Error | null, state?: string) => void,
        ) => {
            callback(null, 'state');
        },
        verify: (
            _request: unknown,
            _state: unknown,
            callback: (error: Error | null, verifier?: string) => void,
        ) => {
            callback(null, VERIFIER);
        },
    } as unknown as StateStore;

    type Outcome =
        | { user: UserEntity }
        | { error: unknown }
        | { fail: unknown }
        | { redirect: string };

    /** runs a request to `/auth/oidc` or its callback through the strategy */
    const runLogin = async (
        query: Record<string, string>,
        onLogin: (profile: OidcProfile) => Promise<UserEntity>,
        tokenEndpointAuthMethod: TokenEndpointAuthMethod = 'client_secret_basic',
    ): Promise<Outcome> => {
        const settings: OidcSettings = {
            issuer,
            clientId: CLIENT_ID,
            clientSecret: CLIENT_SECRET,
            tokenEndpointAuthMethod,
            assumeEmailVerified: false,
        };
        const metadata: OidcProviderMetadata = await discoverProvider(settings);
        const strategy = new OidcStrategy(
            metadata,
            settings,
            acceptingStore,
            'http://localhost:3000/auth/oidc/callback',
            onLogin,
        );
        return new Promise((resolve) => {
            // passport calls these on a copy of the strategy per request
            const run = Object.create(strategy) as {
                authenticate: OidcStrategy['authenticate'];
                success: (user: UserEntity) => void;
                error: (error: unknown) => void;
                fail: (challenge: unknown) => void;
                redirect: (url: string) => void;
            };
            run.success = (user) => {
                resolve({ user });
            };
            run.error = (error) => {
                resolve({ error });
            };
            run.fail = (challenge) => {
                resolve({ fail: challenge });
            };
            run.redirect = (url) => {
                resolve({ redirect: url });
            };
            run.authenticate(
                {
                    query,
                    cookies: {},
                    headers: {},
                } as unknown as Request,
                {},
            );
        });
    };

    const finishLogin = (
        onLogin: (profile: OidcProfile) => Promise<UserEntity>,
        tokenEndpointAuthMethod?: TokenEndpointAuthMethod,
    ): Promise<Outcome> =>
        runLogin(
            { code: CODE, state: 'state' },
            onLogin,
            tokenEndpointAuthMethod,
        );

    const loggedInAs = { uuid: 'user-uuid' } as UserEntity;

    const errorOf = (outcome: Outcome): unknown =>
        'error' in outcome ? outcome.error : undefined;

    test('should start the login with PKCE, the OpenID scopes and the stored state', async () => {
        const outcome = await runLogin({}, () => Promise.resolve(loggedInAs));

        const redirect = new URL('redirect' in outcome ? outcome.redirect : '');
        expect(`${redirect.origin}${redirect.pathname}`).toBe(
            `${issuer}/authorize`,
        );
        const parameters = redirect.searchParams;
        expect(parameters.get('response_type')).toBe('code');
        expect(parameters.get('client_id')).toBe(CLIENT_ID);
        expect(parameters.get('redirect_uri')).toBe(
            'http://localhost:3000/auth/oidc/callback',
        );
        expect(parameters.get('scope')).toBe('openid email profile');
        expect(parameters.get('state')).toBe('state');
        expect(parameters.get('code_challenge_method')).toBe('S256');
        expect(parameters.get('code_challenge')).toMatch(/^[\w-]{43}$/);
    });

    test('should sign in with the profile from userinfo and the account ID of issuer and subject', async () => {
        const profiles: OidcProfile[] = [];
        const outcome = await finishLogin((profile) => {
            profiles.push(profile);
            return Promise.resolve(loggedInAs);
        });

        expect(outcome).toEqual({ user: loggedInAs });
        expect(profiles).toEqual([
            {
                oauthID: oidcAccountId(issuer, 'user-1'),
                email: 'alice@roboticscorp.com',
                emailVerified: true,
                name: 'Alice',
                picture: '',
            },
        ]);
    });

    test('should redeem the code with the PKCE verifier and the client credentials in a Basic header only', async () => {
        const outcome = await finishLogin(() => Promise.resolve(loggedInAs));

        expect(outcome).toEqual({ user: loggedInAs });
        expect(tokenRequest?.get('grant_type')).toBe('authorization_code');
        expect(tokenRequest?.get('code')).toBe(CODE);
        expect(tokenRequest?.get('code_verifier')).toBe(VERIFIER);
        expect(tokenRequest?.get('redirect_uri')).toBe(
            'http://localhost:3000/auth/oidc/callback',
        );
        expect(tokenAuthorization).toMatch(/^Basic /);
        expect(tokenRequest?.has('client_id')).toBe(false);
        expect(tokenRequest?.has('client_secret')).toBe(false);
    });

    test('if client_secret_post is configured, should send the client credentials in the form only', async () => {
        behavior.clientAuthentication = 'client_secret_post';

        const outcome = await finishLogin(
            () => Promise.resolve(loggedInAs),
            'client_secret_post',
        );

        expect(outcome).toEqual({ user: loggedInAs });
        expect(tokenAuthorization).toBeUndefined();
        expect(tokenRequest?.get('client_id')).toBe(CLIENT_ID);
        expect(tokenRequest?.get('client_secret')).toBe(CLIENT_SECRET);
    });

    test('if the provider refuses the client, should refuse the login without signing anyone in', async () => {
        behavior.clientAuthentication = 'client_secret_post';
        const onLogin = jest.fn(() => Promise.resolve(loggedInAs));

        const outcome = await finishLogin(onLogin);

        expect(errorOf(outcome)).toBeInstanceOf(Error);
        expect(onLogin).not.toHaveBeenCalled();
    });

    test.each([
        ['the ID token is for another client', { aud: 'other-client' }, {}],
        [
            'the ID token is from another issuer',
            { iss: 'https://evil.example.com' },
            {},
        ],
        ['userinfo names another subject', {}, { sub: 'user-2' }],
    ])(
        'if %s, should refuse the login without signing anyone in',
        async (_, idTokenClaims, userinfo) => {
            behavior.idTokenClaims = idTokenClaims;
            behavior.userinfo = { ...behavior.userinfo, ...userinfo };
            const onLogin = jest.fn(() => Promise.resolve(loggedInAs));

            const outcome = await finishLogin(onLogin);

            expect(errorOf(outcome)).toBeInstanceOf(AuthFlowException);
            expect(onLogin).not.toHaveBeenCalled();
        },
    );

    test('if userinfo is not JSON, should refuse the login', async () => {
        behavior.userinfoContentType = 'application/jwt';
        const onLogin = jest.fn(() => Promise.resolve(loggedInAs));

        const outcome = await finishLogin(onLogin);

        expect(errorOf(outcome)).toBeInstanceOf(AuthFlowException);
        expect(onLogin).not.toHaveBeenCalled();
    });

    test('if the discovery document names another issuer, should refuse the provider', async () => {
        behavior.discoveryIssuer = 'https://evil.example.com';

        await expect(
            discoverProvider({
                issuer,
                tokenEndpointAuthMethod: 'client_secret_basic',
            }),
        ).rejects.toThrow(OidcConfigurationError);
    });
});

const startService = (): void => {
    new OidcLoginService(
        {} as AuthService,
        {} as OAuthLoginStateService,
    ).onModuleInit();
};

describe('OIDC Settings', () => {
    const variables = [
        'OIDC_ISSUER',
        'OIDC_CLIENT_ID',
        'OIDC_CLIENT_SECRET',
        'OIDC_TOKEN_ENDPOINT_AUTH_METHOD',
        'OIDC_ASSUME_EMAIL_VERIFIED',
    ];
    let saved: Record<string, string | undefined>;

    beforeEach(() => {
        saved = Object.fromEntries(
            variables.map((name) => [name, process.env[name]]),
        );
        process.env.OIDC_ISSUER = 'https://idp.example.com';
        process.env.OIDC_CLIENT_ID = CLIENT_ID;
        process.env.OIDC_CLIENT_SECRET = CLIENT_SECRET;
        delete process.env.OIDC_TOKEN_ENDPOINT_AUTH_METHOD;
        delete process.env.OIDC_ASSUME_EMAIL_VERIFIED;
    });

    afterEach(() => {
        for (const name of variables) {
            if (saved[name] === undefined) {
                Reflect.deleteProperty(process.env, name);
            } else {
                process.env[name] = saved[name];
            }
        }
    });

    test('should authenticate at the token endpoint with client_secret_basic by default', () => {
        expect(oidcSettingsFromEnvironment()?.tokenEndpointAuthMethod).toBe(
            'client_secret_basic',
        );
    });

    test('should accept client_secret_post', () => {
        process.env.OIDC_TOKEN_ENDPOINT_AUTH_METHOD = 'client_secret_post';

        expect(oidcSettingsFromEnvironment()?.tokenEndpointAuthMethod).toBe(
            'client_secret_post',
        );
    });

    test.each([
        ['OIDC_TOKEN_ENDPOINT_AUTH_METHOD', 'private_key_jwt'],
        ['OIDC_ASSUME_EMAIL_VERIFIED', 'yes'],
    ])('if %s is %p, should refuse to start', (name, value) => {
        process.env[name] = value;

        expect(startService).toThrow(Error);
    });

    test('if OIDC is not configured, should start without checking the other settings', () => {
        delete process.env.OIDC_ISSUER;
        process.env.OIDC_TOKEN_ENDPOINT_AUTH_METHOD = 'private_key_jwt';

        expect(oidcSettingsFromEnvironment()).toBeUndefined();
        expect(startService).not.toThrow();
    });
});

describe('OIDC Auth Guard', () => {
    const guard = new OidcAuthGuard({} as OidcLoginService);
    const user = { uuid: 'user-uuid' } as UserEntity;

    test('should pass the signed-in user on', () => {
        expect(guard.handleRequest(null, user)).toBe(user);
    });

    test('if the token request was refused, should send the user to the login page without the provider text', () => {
        const error = new Error(
            'Invalid client credentials <b>provider text</b>',
        );

        expect(() => guard.handleRequest(error, false)).toThrow(
            new AuthFlowException(OIDC_LOGIN_FAILED_MESSAGE),
        );
    });

    test('if the user canceled at the provider, should send the user to the login page', () => {
        expect(() => guard.handleRequest(null, false)).toThrow(
            new AuthFlowException(OIDC_LOGIN_CANCELED_MESSAGE),
        );
    });

    test('should keep refusals that are already HTTP errors', () => {
        const refusal = new NotFoundException();

        expect(() => guard.handleRequest(refusal, false)).toThrow(refusal);
    });
});
