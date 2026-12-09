import { discoverProvider, OidcStrategy } from '@/endpoints/auth/oidc.strategy';
import {
    oidcAccountId,
    OidcConfigurationError,
    OidcProfile,
    OidcProviderMetadata,
} from '@/services/oidc';
import { AuthFlowException } from '@/types/auth-flow-exception';
import { UserEntity } from '@kleinkram/backend-common/entities/user/user.entity';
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

const CLIENT_ID = 'kleinkram';
const CLIENT_SECRET = 'client-secret';
const CODE = 'authorization-code';
const VERIFIER = 'pkce-code-verifier';

const base64url = (value: unknown): string =>
    Buffer.from(JSON.stringify(value)).toString('base64url');

interface ProviderBehavior {
    idTokenClaims: Record<string, unknown>;
    userinfo: Record<string, unknown>;
    userinfoContentType: string;
    discoveryIssuer?: string;
}

const respond = (
    response: ServerResponse,
    body: unknown,
    contentType = 'application/json',
): void => {
    response.writeHead(200, { 'Content-Type': contentType });
    response.end(JSON.stringify(body));
};

describe('OIDC Strategy', () => {
    let server: Server;
    let issuer: string;
    let behavior: ProviderBehavior;
    /** the form of the last token request */
    let tokenRequest: URLSearchParams | undefined;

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
                        'client_secret_post',
                    ],
                });
                return;
            }
            if (request.url === '/token') {
                tokenRequest = new URLSearchParams(
                    Buffer.concat(chunks).toString(),
                );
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
        behavior = {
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
    ): Promise<Outcome> => {
        const metadata: OidcProviderMetadata = await discoverProvider(issuer);
        const strategy = new OidcStrategy(
            metadata,
            {
                issuer,
                clientId: CLIENT_ID,
                clientSecret: CLIENT_SECRET,
                assumeEmailVerified: false,
            },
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
    ): Promise<Outcome> => runLogin({ code: CODE, state: 'state' }, onLogin);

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

    test('should redeem the code with the PKCE verifier and the client secret in the body', async () => {
        await finishLogin(() => Promise.resolve(loggedInAs));

        expect(tokenRequest?.get('code')).toBe(CODE);
        expect(tokenRequest?.get('code_verifier')).toBe(VERIFIER);
        expect(tokenRequest?.get('client_id')).toBe(CLIENT_ID);
        expect(tokenRequest?.get('client_secret')).toBe(CLIENT_SECRET);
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

        await expect(discoverProvider(issuer)).rejects.toThrow(
            OidcConfigurationError,
        );
    });
});
