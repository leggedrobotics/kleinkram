import {
    checkIdToken,
    discoveryUrl,
    isAllowedProviderUrl,
    oidcAccountId,
    OidcConfigurationError,
    parseProviderMetadata,
    profileFromUserinfo,
    tokenRequest,
} from '@/services/oidc';
import { AuthFlowException } from '@/types/auth-flow-exception';

const ISSUER = 'https://idp.example.com/realms/robotics';
const BASIC = 'client_secret_basic';
const CLIENT_ID = 'kleinkram';
const NOW = 1_800_000_000;

const settings = {
    issuer: ISSUER,
    clientId: CLIENT_ID,
    assumeEmailVerified: false,
};

const base64url = (value: unknown): string =>
    Buffer.from(JSON.stringify(value)).toString('base64url');

/** an unsigned JWT; the login does not check the signature */
const idToken = (claims: Record<string, unknown>): string =>
    `${base64url({ alg: 'RS256' })}.${base64url({
        iss: ISSUER,
        aud: CLIENT_ID,
        sub: 'user-1',
        exp: NOW + 300,
        iat: NOW,
        ...claims,
    })}.signature`;

const discoveryDocument = (overrides: Record<string, unknown> = {}) => ({
    issuer: ISSUER,
    authorization_endpoint: `${ISSUER}/protocol/openid-connect/auth`,
    token_endpoint: `${ISSUER}/protocol/openid-connect/token`,
    userinfo_endpoint: `${ISSUER}/protocol/openid-connect/userinfo`,
    response_types_supported: ['code', 'id_token'],
    code_challenge_methods_supported: ['plain', 'S256'],
    token_endpoint_auth_methods_supported: [
        'client_secret_basic',
        'client_secret_post',
    ],
    ...overrides,
});

describe('OIDC Provider Addresses', () => {
    test.each([
        ['https://idp.example.com'],
        ['http://localhost:8080/realms/dev'],
        ['http://127.0.0.1:9000'],
        ['http://[::1]:9000'],
    ])('should accept %s', (url) => {
        expect(isAllowedProviderUrl(url)).toBe(true);
    });

    test.each([
        // eslint-disable-next-line unicorn/prefer-https -- plain http is refused
        ['http://idp.example.com'],
        ['http://keycloak:8080'],
        ['https://user:password@idp.example.com'],
        ['javascript:alert(1)'],
        ['not a url'],
        [undefined],
    ])('should refuse %s', (url) => {
        expect(isAllowedProviderUrl(url)).toBe(false);
    });

    test('should append the discovery path to the issuer without doubling the slash', () => {
        expect(discoveryUrl('https://tenant.example.com/')).toBe(
            'https://tenant.example.com/.well-known/openid-configuration',
        );
        expect(discoveryUrl(ISSUER)).toBe(
            `${ISSUER}/.well-known/openid-configuration`,
        );
    });
});

describe('OIDC Discovery Document', () => {
    test('should return the endpoints of a valid document', () => {
        expect(
            parseProviderMetadata(discoveryDocument(), ISSUER, BASIC),
        ).toEqual({
            issuer: ISSUER,
            authorizationEndpoint: `${ISSUER}/protocol/openid-connect/auth`,
            tokenEndpoint: `${ISSUER}/protocol/openid-connect/token`,
            userinfoEndpoint: `${ISSUER}/protocol/openid-connect/userinfo`,
        });
    });

    test('should accept a document without the optional lists', () => {
        const document: Record<string, unknown> = discoveryDocument();
        delete document.code_challenge_methods_supported;
        delete document.token_endpoint_auth_methods_supported;
        expect(() =>
            parseProviderMetadata(document, ISSUER, BASIC),
        ).not.toThrow();
    });

    test('if the issuer of the document differs from the configured one, should refuse it', () => {
        expect(() =>
            parseProviderMetadata(
                discoveryDocument({ issuer: `${ISSUER}/` }),
                ISSUER,
                BASIC,
            ),
        ).toThrow(OidcConfigurationError);
    });

    test('if the configured issuer is plain http on another host, should refuse it', () => {
        // eslint-disable-next-line unicorn/prefer-https -- plain http is refused
        const issuer = 'http://idp.example.com';
        expect(() =>
            parseProviderMetadata(discoveryDocument({ issuer }), issuer, BASIC),
        ).toThrow(OidcConfigurationError);
    });

    test.each([
        ['authorization_endpoint'],
        ['token_endpoint'],
        ['userinfo_endpoint'],
    ])('if %s is missing or plain http, should refuse the document', (name) => {
        expect(() =>
            parseProviderMetadata(
                discoveryDocument({ [name]: undefined }),
                ISSUER,
                BASIC,
            ),
        ).toThrow(OidcConfigurationError);
        expect(() =>
            parseProviderMetadata(
                discoveryDocument({
                    // eslint-disable-next-line unicorn/prefer-https -- plain http is refused
                    [name]: 'http://idp.example.com/x',
                }),
                ISSUER,
                BASIC,
            ),
        ).toThrow(OidcConfigurationError);
    });

    test('if the provider does not support PKCE with S256, should refuse it', () => {
        expect(() =>
            parseProviderMetadata(
                discoveryDocument({
                    code_challenge_methods_supported: ['plain'],
                }),
                ISSUER,
                BASIC,
            ),
        ).toThrow(OidcConfigurationError);
    });

    test.each([
        ['client_secret_basic', ['client_secret_post']],
        ['client_secret_post', ['client_secret_basic']],
    ] as const)(
        'if %s is configured but the provider only lists %p, should refuse it',
        (method, supported) => {
            expect(() =>
                parseProviderMetadata(
                    discoveryDocument({
                        token_endpoint_auth_methods_supported: supported,
                    }),
                    ISSUER,
                    method,
                ),
            ).toThrow(OidcConfigurationError);
        },
    );

    test('if the document is not an object, should refuse it', () => {
        expect(() => parseProviderMetadata([], ISSUER, BASIC)).toThrow(
            OidcConfigurationError,
        );
    });
});

describe('OIDC ID Token', () => {
    test('should return the subject of a valid token', () => {
        expect(checkIdToken(idToken({}), settings, NOW)).toBe('user-1');
    });

    test('should accept an audience list with this client as authorized party', () => {
        expect(
            checkIdToken(
                idToken({ aud: [CLIENT_ID, 'other'], azp: CLIENT_ID }),
                settings,
                NOW,
            ),
        ).toBe('user-1');
    });

    test.each([
        ['no token', undefined],
        ['an encrypted token', 'a.b.c.d.e'],
        ['a payload that is not JSON', 'a.bm90IGpzb24.c'],
        ['another issuer', idToken({ iss: 'https://evil.example.com' })],
        ['another audience', idToken({ aud: 'other-client' })],
        [
            'several audiences without authorized party',
            idToken({ aud: [CLIENT_ID, 'other'] }),
        ],
        [
            'another authorized party',
            idToken({ aud: [CLIENT_ID, 'other'], azp: 'other' }),
        ],
        ['an expired token', idToken({ exp: NOW - 120 })],
        ['no expiry', idToken({ exp: undefined })],
        ['no subject', idToken({ sub: '' })],
    ])('if the token has %s, should refuse the login', (_, token) => {
        expect(() => checkIdToken(token, settings, NOW)).toThrow(
            AuthFlowException,
        );
    });

    test('should allow a minute of clock skew', () => {
        expect(checkIdToken(idToken({ exp: NOW - 30 }), settings, NOW)).toBe(
            'user-1',
        );
    });
});

const userinfo = (claims: Record<string, unknown> = {}) => ({
    sub: 'user-1',
    email: 'alice@roboticscorp.com',
    email_verified: true,
    name: 'Alice',
    picture: 'https://idp.example.com/alice.png',
    ...claims,
});

describe('OIDC Userinfo', () => {
    test('should build the profile with issuer and subject as account ID', () => {
        expect(profileFromUserinfo(userinfo(), 'user-1', settings)).toEqual({
            oauthID: oidcAccountId(ISSUER, 'user-1'),
            email: 'alice@roboticscorp.com',
            emailVerified: true,
            name: 'Alice',
            picture: 'https://idp.example.com/alice.png',
        });
    });

    test('should give different account IDs to the same subject at different issuers', () => {
        expect(oidcAccountId(ISSUER, 'user-1')).not.toBe(
            oidcAccountId('https://other.example.com', 'user-1'),
        );
    });

    test('if the subject differs from the one of the ID token, should refuse the login', () => {
        expect(() =>
            profileFromUserinfo(
                userinfo({ sub: 'user-2' }),
                'user-1',
                settings,
            ),
        ).toThrow(AuthFlowException);
    });

    test('should accept the string "true" as verified', () => {
        expect(
            profileFromUserinfo(
                userinfo({ email_verified: 'true' }),
                'user-1',
                settings,
            ).emailVerified,
        ).toBe(true);
    });

    test('if `email_verified` is missing, the email should be unverified', () => {
        expect(
            profileFromUserinfo(
                userinfo({ email_verified: undefined }),
                'user-1',
                settings,
            ).emailVerified,
        ).toBe(false);
    });

    test('if `email_verified` is missing and the provider is trusted to verify emails, the email should be verified', () => {
        expect(
            profileFromUserinfo(
                userinfo({ email_verified: undefined }),
                'user-1',
                { ...settings, assumeEmailVerified: true },
            ).emailVerified,
        ).toBe(true);
    });

    test.each([[false], ['false']])(
        'if `email_verified` is %p, the email should be unverified even if the provider is trusted',
        (claim) => {
            expect(
                profileFromUserinfo(
                    userinfo({ email_verified: claim }),
                    'user-1',
                    { ...settings, assumeEmailVerified: true },
                ).emailVerified,
            ).toBe(false);
        },
    );

    test('should fall back to the preferred username, the email and the subject as name', () => {
        expect(
            profileFromUserinfo(
                userinfo({ name: undefined, preferred_username: 'alice' }),
                'user-1',
                settings,
            ).name,
        ).toBe('alice');
        expect(
            profileFromUserinfo(userinfo({ name: ' ' }), 'user-1', settings)
                .name,
        ).toBe('alice@roboticscorp.com');
        expect(
            profileFromUserinfo({ sub: 'user-1' }, 'user-1', settings).name,
        ).toBe('user-1');
    });

    test('if the picture is not an https address, should leave it out', () => {
        expect(
            profileFromUserinfo(
                userinfo({ picture: 'javascript:alert(1)' }),
                'user-1',
                settings,
            ).picture,
        ).toBe('');
    });
});

describe('OIDC Token Request', () => {
    const credentials = {
        clientId: '2598@kleinkram',
        clientSecret: 'se:cret+/ x',
    };
    const parameters = {
        // eslint-disable-next-line @typescript-eslint/naming-convention
        grant_type: 'authorization_code',
        // eslint-disable-next-line @typescript-eslint/naming-convention
        code_verifier: 'verifier',
    };

    test('should send form-encoded client credentials in a Basic header and not in the form', () => {
        const { headers, body } = tokenRequest(
            { ...credentials, tokenEndpointAuthMethod: 'client_secret_basic' },
            'code',
            parameters,
        );

        expect(headers.Authorization).toBe(
            `Basic ${Buffer.from('2598%40kleinkram:se%3Acret%2B%2F+x').toString('base64')}`,
        );
        expect(Object.fromEntries(body)).toEqual({
            ...parameters,
            code: 'code',
        });
    });

    test('should send the client credentials in the form for client_secret_post, without a header', () => {
        const { headers, body } = tokenRequest(
            { ...credentials, tokenEndpointAuthMethod: 'client_secret_post' },
            'code',
            parameters,
        );

        expect(headers.Authorization).toBeUndefined();
        expect(body.get('client_id')).toBe(credentials.clientId);
        expect(body.get('client_secret')).toBe(credentials.clientSecret);
    });
});
