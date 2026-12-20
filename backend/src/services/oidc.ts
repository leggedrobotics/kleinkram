import { AuthFlowException } from '@/types/auth-flow-exception';
import { SignInFailureReason } from '@kleinkram/shared';

/**
 * Checks for the generic OpenID Connect login (OpenID Connect Core 1.0 and
 * Discovery 1.0). They are kept free of I/O so they can be tested alone.
 */

/** how the API authenticates at the token endpoint (RFC 6749 section 2.3.1) */
export const TOKEN_ENDPOINT_AUTH_METHODS = [
    'client_secret_basic',
    'client_secret_post',
] as const;

export type TokenEndpointAuthMethod =
    (typeof TOKEN_ENDPOINT_AUTH_METHODS)[number];

export const isTokenEndpointAuthMethod = (
    value: unknown,
): value is TokenEndpointAuthMethod =>
    TOKEN_ENDPOINT_AUTH_METHODS.includes(value as TokenEndpointAuthMethod);

export interface OidcSettings {
    issuer: string;
    clientId: string;
    clientSecret: string;
    /** see `OIDC_TOKEN_ENDPOINT_AUTH_METHOD` */
    tokenEndpointAuthMethod: TokenEndpointAuthMethod;
    /** see `OIDC_ASSUME_EMAIL_VERIFIED` */
    assumeEmailVerified: boolean;
}

/** the parts of the discovery document the login uses */
export interface OidcProviderMetadata {
    issuer: string;
    authorizationEndpoint: string;
    tokenEndpoint: string;
    userinfoEndpoint: string;
}

/** what the login hands to `AuthService` */
export interface OidcProfile {
    /** issuer and subject, see `oidcAccountId` */
    oauthID: string;
    email: string | undefined;
    emailVerified: boolean;
    name: string;
    picture: string;
}

export class OidcConfigurationError extends Error {}

export const OIDC_LOGIN_FAILED_MESSAGE =
    'The login provider sent an invalid response. Please try again or contact your administrator.';

/** how far the clocks of the provider and the API may differ */
const CLOCK_SKEW_SECONDS = 60;

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Whether the API may talk to this address of the provider. Plain http is
 * only accepted on the loopback interface, for a provider running next to
 * the API during development and in tests.
 */
export const isAllowedProviderUrl = (value: unknown): value is string => {
    if (typeof value !== 'string') return false;
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        return false;
    }
    if (url.username !== '' || url.password !== '') return false;
    if (url.protocol === 'https:') return true;
    return url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname);
};

/** Discovery 1.0 section 4: the path is appended to the issuer */
export const discoveryUrl = (issuer: string): string =>
    `${issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Checks the discovery document against the configured issuer and the way
 * the API talks to the provider: authorization code flow with PKCE (S256)
 * and the configured client authentication at the token endpoint.
 *
 * @throws OidcConfigurationError naming what does not fit
 */
export const parseProviderMetadata = (
    document: unknown,
    configuredIssuer: string,
    tokenEndpointAuthMethod: TokenEndpointAuthMethod,
): OidcProviderMetadata => {
    if (!isAllowedProviderUrl(configuredIssuer)) {
        throw new OidcConfigurationError(
            'OIDC_ISSUER must be an https address (http only on localhost)',
        );
    }
    if (!isRecord(document)) {
        throw new OidcConfigurationError(
            'the discovery document is not a JSON object',
        );
    }
    // Discovery 1.0 section 4.3: the issuer must be exactly the configured one
    if (document.issuer !== configuredIssuer) {
        throw new OidcConfigurationError(
            `the discovery document names the issuer ${JSON.stringify(document.issuer)}, but OIDC_ISSUER is ${JSON.stringify(configuredIssuer)}`,
        );
    }

    const endpoint = (name: string): string => {
        const value = document[name];
        if (!isAllowedProviderUrl(value)) {
            throw new OidcConfigurationError(
                `${name} is missing or not an https address`,
            );
        }
        return value;
    };

    const supports = (name: string, required: string): void => {
        const values = document[name];
        if (values === undefined) return;
        if (!Array.isArray(values) || !values.includes(required)) {
            throw new OidcConfigurationError(
                `the provider does not list ${required} in ${name}`,
            );
        }
    };
    supports('response_types_supported', 'code');
    supports('code_challenge_methods_supported', 'S256');
    supports('token_endpoint_auth_methods_supported', tokenEndpointAuthMethod);

    return {
        issuer: configuredIssuer,
        authorizationEndpoint: endpoint('authorization_endpoint'),
        tokenEndpoint: endpoint('token_endpoint'),
        userinfoEndpoint: endpoint('userinfo_endpoint'),
    };
};

/** application/x-www-form-urlencoded, as RFC 6749 appendix B requires */
const formUrlEncode = (value: string): string =>
    new URLSearchParams({ value }).toString().slice('value='.length);

/**
 * The headers and form of the token request that redeems an authorization
 * code. The client authenticates with exactly one method: with
 * `client_secret_basic` the form carries neither client ID nor secret.
 *
 * @param parameters what passport-oauth2 sends besides the code
 *   (`grant_type`, `redirect_uri`, `code_verifier`)
 */
export const tokenRequest = (
    settings: Pick<
        OidcSettings,
        'clientId' | 'clientSecret' | 'tokenEndpointAuthMethod'
    >,
    code: string,
    parameters: Record<string, string>,
): { headers: Record<string, string>; body: URLSearchParams } => {
    const body = new URLSearchParams({ ...parameters, code });
    const headers: Record<string, string> = {
        // eslint-disable-next-line @typescript-eslint/naming-convention
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
    };
    if (settings.tokenEndpointAuthMethod === 'client_secret_basic') {
        const credentials = `${formUrlEncode(settings.clientId)}:${formUrlEncode(settings.clientSecret)}`;
        headers.Authorization = `Basic ${Buffer.from(credentials).toString('base64')}`;
    } else {
        body.set('client_id', settings.clientId);
        body.set('client_secret', settings.clientSecret);
    }
    return { headers, body };
};

const refuse = (reason: string): never => {
    throw new AuthFlowException(`${OIDC_LOGIN_FAILED_MESSAGE} (${reason})`, {
        reason: SignInFailureReason.PROVIDER_ERROR,
    });
};

/**
 * The claims of the ID token from the token response, after the checks of
 * Core 1.0 section 3.1.3.7. The signature is not checked: the API received
 * the token directly from the token endpoint over TLS, which item 6 allows
 * in place of the signature. No `nonce` is sent, PKCE binds the code to
 * this login instead.
 *
 * @returns the subject of the token
 */
export const checkIdToken = (
    idToken: unknown,
    settings: Pick<OidcSettings, 'issuer' | 'clientId'>,
    nowSeconds: number = Date.now() / 1000,
): string => {
    if (typeof idToken !== 'string') return refuse('no ID token');
    const parts = idToken.split('.');
    // a JWS in compact form; an encrypted ID token has five parts
    if (parts.length !== 3) return refuse('malformed ID token');

    let claims: unknown;
    try {
        claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
    } catch {
        return refuse('malformed ID token');
    }
    if (!isRecord(claims)) return refuse('malformed ID token');

    if (claims.iss !== settings.issuer) return refuse('wrong ID token issuer');

    const audience = claims.aud;
    const audiences = Array.isArray(audience) ? audience : [audience];
    if (!audiences.includes(settings.clientId)) {
        return refuse('ID token not issued for this client');
    }
    if (
        (audiences.length > 1 || claims.azp !== undefined) &&
        claims.azp !== settings.clientId
    ) {
        return refuse('ID token not issued for this client');
    }

    if (
        typeof claims.exp !== 'number' ||
        claims.exp + CLOCK_SKEW_SECONDS < nowSeconds
    ) {
        return refuse('ID token expired');
    }

    if (typeof claims.sub !== 'string' || claims.sub === '') {
        return refuse('ID token without subject');
    }
    return claims.sub;
};

/**
 * The account ID of a login. `sub` is only unique at its issuer, so the
 * issuer is part of the ID: after `OIDC_ISSUER` changes, logins of the new
 * provider never reach accounts created through the old one.
 */
export const oidcAccountId = (issuer: string, subject: string): string =>
    JSON.stringify([issuer, subject]);

const isTrue = (value: unknown): boolean => value === true || value === 'true';

const nonEmptyString = (value: unknown): string | undefined =>
    typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;

/**
 * The profile of a login from the userinfo response. Its `sub` must be the
 * one of the ID token (Core 1.0 section 5.3.2).
 */
export const profileFromUserinfo = (
    userinfo: unknown,
    idTokenSubject: string,
    settings: Pick<OidcSettings, 'issuer' | 'assumeEmailVerified'>,
): OidcProfile => {
    if (!isRecord(userinfo)) return refuse('malformed userinfo response');
    if (userinfo.sub !== idTokenSubject) {
        return refuse('userinfo does not match the ID token');
    }

    const email = nonEmptyString(userinfo.email);
    const claim = userinfo.email_verified;
    const emailVerified =
        isTrue(claim) || (settings.assumeEmailVerified && claim === undefined);

    const picture = nonEmptyString(userinfo.picture);
    return {
        oauthID: oidcAccountId(settings.issuer, idTokenSubject),
        email,
        emailVerified,
        name:
            nonEmptyString(userinfo.name) ??
            nonEmptyString(userinfo.preferred_username) ??
            email ??
            idTokenSubject,
        // shown as an image in the web app, so only https addresses
        picture: picture?.startsWith('https://') ? picture : '',
    };
};
