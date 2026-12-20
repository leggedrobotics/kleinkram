import { AuthAuditService, originOf } from '@/services/auth-audit.service';
import { AuthService } from '@/services/auth.service';
import {
    loginStateOptions,
    OAuthLoginStateService,
} from '@/services/oauth-login-state.service';
import {
    checkIdToken,
    discoveryUrl,
    isAllowedProviderUrl,
    isTokenEndpointAuthMethod,
    OIDC_LOGIN_FAILED_MESSAGE,
    OidcConfigurationError,
    OidcProfile,
    OidcProviderMetadata,
    OidcSettings,
    parseProviderMetadata,
    profileFromUserinfo,
    TOKEN_ENDPOINT_AUTH_METHODS,
    tokenRequest,
} from '@/services/oidc';
import { AuthFlowException } from '@/types/auth-flow-exception';
import { UserEntity } from '@kleinkram/backend-common/entities/user/user.entity';
import env from '@kleinkram/backend-common/environment';
import { Providers, SignInFailureReason } from '@kleinkram/shared';
import {
    ExecutionContext,
    HttpException,
    Injectable,
    NotFoundException,
    OnApplicationBootstrap,
    OnModuleInit,
} from '@nestjs/common';
import { AuthGuard, PassportStrategy } from '@nestjs/passport';
import type { Request } from 'express';
import { Strategy as OAuth2Strategy, StateStore } from 'passport-oauth2';
import logger from '../../logger';

const HTTP_TIMEOUT_MS = 10_000;

export const OIDC_LOGIN_CANCELED_MESSAGE =
    'The login was canceled or refused at the login provider.';

export const OIDC_UNAVAILABLE_MESSAGE =
    'The login provider is not reachable. Please try again later or contact your administrator.';

/**
 * The settings from the environment; `undefined` if OIDC login is off.
 *
 * @throws OidcConfigurationError if a setting has an invalid value
 */
export const oidcSettingsFromEnvironment = (): OidcSettings | undefined => {
    const issuer = env.OIDC_ISSUER;
    const clientId = env.OIDC_CLIENT_ID;
    const clientSecret = env.OIDC_CLIENT_SECRET;
    if (
        issuer === undefined ||
        clientId === undefined ||
        clientSecret === undefined
    ) {
        return undefined;
    }
    const tokenEndpointAuthMethod =
        env.OIDC_TOKEN_ENDPOINT_AUTH_METHOD ?? 'client_secret_basic';
    if (!isTokenEndpointAuthMethod(tokenEndpointAuthMethod)) {
        throw new OidcConfigurationError(
            `OIDC_TOKEN_ENDPOINT_AUTH_METHOD must be one of ${TOKEN_ENDPOINT_AUTH_METHODS.join(', ')}`,
        );
    }
    return {
        issuer,
        clientId,
        clientSecret,
        tokenEndpointAuthMethod,
        assumeEmailVerified: env.OIDC_ASSUME_EMAIL_VERIFIED,
    };
};

const fetchJson = async (
    url: string,
    headers: Record<string, string> = {},
): Promise<unknown> => {
    const response = await fetch(url, {
        headers: { Accept: 'application/json', ...headers },
        // only the addresses checked against the discovery document count
        redirect: 'error',
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
    if (!response.ok) {
        throw new Error(`${url} answered ${String(response.status)}`);
    }
    // a signed or encrypted userinfo response (application/jwt) is not read
    const contentType = response.headers.get('content-type') ?? '';
    if (!contentType.includes('application/json')) {
        throw new Error(`${url} answered with ${contentType}, not JSON`);
    }
    return response.json() as Promise<unknown>;
};

export const discoverProvider = async (
    settings: Pick<OidcSettings, 'issuer' | 'tokenEndpointAuthMethod'>,
): Promise<OidcProviderMetadata> => {
    if (!isAllowedProviderUrl(settings.issuer)) {
        throw new OidcConfigurationError(
            'OIDC_ISSUER must be an https address (http only on localhost)',
        );
    }
    return parseProviderMetadata(
        await fetchJson(discoveryUrl(settings.issuer)),
        settings.issuer,
        settings.tokenEndpointAuthMethod,
    );
};

/** the callback of `OAuth2.getOAuthAccessToken` in node-oauth */
type TokenCallback = (
    error: Error | { statusCode: number; data: string } | null,
    accessToken?: string,
    refreshToken?: string,
    results?: Record<string, unknown>,
) => void;

type TokenResponse =
    | { ok: true; results: Record<string, unknown> }
    /** in the form passport-oauth2 turns into a `TokenError` */
    | { ok: false; statusCode: number; data: string };

/** the `error` code of a token error response, for the log */
const tokenErrorCode = (body: string): string => {
    try {
        const { error } = JSON.parse(body) as { error?: unknown };
        return typeof error === 'string' ? error : 'no error code';
    } catch {
        return 'no JSON body';
    }
};

const redeemCode = async (
    tokenEndpoint: string,
    settings: OidcSettings,
    code: string,
    parameters: Record<string, string>,
): Promise<TokenResponse> => {
    const { headers, body } = tokenRequest(settings, code, parameters);
    const response = await fetch(tokenEndpoint, {
        method: 'POST',
        headers,
        body,
        redirect: 'error',
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
    const data = await response.text();
    if (!response.ok) {
        logger.warn(
            `OIDC token request answered ${String(response.status)} (${tokenErrorCode(data)}); check OIDC_TOKEN_ENDPOINT_AUTH_METHOD and the client at the provider`,
        );
        return { ok: false, statusCode: response.status, data };
    }
    const results: unknown = JSON.parse(data);
    if (typeof results !== 'object' || results === null) {
        throw new Error('the token response is not a JSON object');
    }
    return { ok: true, results: results as Record<string, unknown> };
};

/**
 * Login with the OpenID Connect provider configured in the environment:
 * authorization code flow with PKCE, bound to the browser by the same state
 * store as the Google and GitHub logins.
 */
export class OidcStrategy extends PassportStrategy(
    OAuth2Strategy,
    Providers.OIDC,
    // passport-oauth2 then passes the token response with the ID token
    // (`results`) to `validate`
    5,
) {
    private readonly userinfoEndpoint: string;

    constructor(
        metadata: OidcProviderMetadata,
        private readonly settings: OidcSettings,
        store: StateStore,
        callbackURL: string,
        private readonly onLogin: (profile: OidcProfile) => Promise<UserEntity>,
    ) {
        super({
            // binds the login to this browser (state + PKCE), see
            // OAuthLoginStateService
            pkce: true,
            store,
            authorizationURL: metadata.authorizationEndpoint,
            tokenURL: metadata.tokenEndpoint,
            clientID: settings.clientId,
            clientSecret: settings.clientSecret,
            callbackURL,
            scope: ['openid', 'email', 'profile'],
        });
        this.userinfoEndpoint = metadata.userinfoEndpoint;

        // passport-oauth2 always sends the client secret in the form; this
        // request authenticates with the configured method only
        const exchange = (
            code: string,
            parameters: Record<string, string>,
            callback: TokenCallback,
        ): void => {
            redeemCode(metadata.tokenEndpoint, settings, code, parameters)
                .then((response) => {
                    if (!response.ok) {
                        callback({
                            statusCode: response.statusCode,
                            data: response.data,
                        });
                        return;
                    }
                    const { refresh_token: refreshToken, ...results } =
                        response.results;
                    callback(
                        null,
                        typeof results.access_token === 'string'
                            ? results.access_token
                            : undefined,
                        typeof refreshToken === 'string'
                            ? refreshToken
                            : undefined,
                        results,
                    );
                })
                .catch((error: unknown) => {
                    logger.warn(`OIDC token request failed: ${String(error)}`);
                    callback(
                        error instanceof Error
                            ? error
                            : new Error(String(error)),
                    );
                });
        };
        // the typings of `oauth` do not allow the `null` error of a success
        this._oauth2.getOAuthAccessToken =
            exchange as unknown as typeof this._oauth2.getOAuthAccessToken;
    }

    async validate(
        _accessToken: string,
        _refreshToken: string,
        results: unknown,
        userinfo: unknown,
    ): Promise<UserEntity> {
        const subject = checkIdToken(
            // eslint-disable-next-line @typescript-eslint/naming-convention
            (results as { id_token?: unknown } | undefined)?.id_token,
            this.settings,
        );
        const user = await this.onLogin(
            profileFromUserinfo(userinfo, subject, this.settings),
        );
        logger.debug(`Login successful for ${user.uuid}`);
        return user;
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    authenticate(request: Request, options?: any): void {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        options.state = loginStateOptions(request);
        super.authenticate(request, options);
    }

    /** the raw userinfo response; checked together with the ID token */
    userProfile(
        accessToken: string,
        done: (error?: unknown, profile?: unknown) => void,
    ): void {
        fetchJson(this.userinfoEndpoint, {
            Authorization: `Bearer ${accessToken}`,
        })
            .then((userinfo) => {
                done(null, userinfo);
            })
            .catch((error: unknown) => {
                logger.warn(`OIDC userinfo request failed: ${String(error)}`);
                done(
                    new AuthFlowException(
                        `${OIDC_LOGIN_FAILED_MESSAGE} (userinfo request failed)`,
                        { reason: SignInFailureReason.PROVIDER_ERROR },
                    ),
                );
            });
    }
}

/**
 * Registers the OIDC strategy with passport once the discovery document of
 * the provider was read. Discovery runs on the first login (and once at
 * start to report a wrong configuration early), so that a provider that is
 * down while the API starts does not turn the login off until a restart.
 */
@Injectable()
export class OidcLoginService implements OnModuleInit, OnApplicationBootstrap {
    private registered: Promise<void> | undefined;

    constructor(
        private readonly authService: AuthService,
        private readonly oauthLoginState: OAuthLoginStateService,
    ) {}

    /** refuses to start with an invalid setting */
    onModuleInit(): void {
        oidcSettingsFromEnvironment();
    }

    onApplicationBootstrap(): void {
        if (oidcSettingsFromEnvironment() === undefined) return;
        this.ensureStrategy().catch(() => {
            // logged in ensureStrategy; retried on the next login
        });
    }

    async ensureStrategy(): Promise<void> {
        const settings = oidcSettingsFromEnvironment();
        if (settings === undefined) throw new NotFoundException();
        // concurrent first logins share one discovery
        this.registered ??= this.register(settings).catch((error: unknown) => {
            this.registered = undefined;
            throw error;
        });
        return this.registered;
    }

    private async register(settings: OidcSettings): Promise<void> {
        let metadata: OidcProviderMetadata;
        try {
            metadata = await discoverProvider(settings);
        } catch (error) {
            logger.error(
                `OIDC discovery for ${settings.issuer} failed: ${String(error)}`,
            );
            throw new AuthFlowException(OIDC_UNAVAILABLE_MESSAGE, {
                reason: SignInFailureReason.PROVIDER_ERROR,
            });
        }
        // registers itself with passport under `Providers.OIDC`
        new OidcStrategy(
            metadata,
            settings,
            this.oauthLoginState.store,
            `${env.BACKEND_URL}/auth/oidc/callback`,
            (profile) => this.authService.validateAndCreateUserByOidc(profile),
        );
        logger.info(`OIDC login enabled for ${settings.issuer}`);
    }
}

@Injectable()
export class OidcAuthGuard extends AuthGuard(Providers.OIDC) {
    constructor(private readonly oidcLogin: OidcLoginService) {
        super();
    }

    async canActivate(context: ExecutionContext): Promise<boolean> {
        await this.oidcLogin.ensureStrategy();
        return (await super.canActivate(context)) as boolean;
    }

    /**
     * Sends a failed login back to the login page of the web app, like the
     * refusals of `AuthService`. The provider's own error text is only
     * logged: it is not shown to the user.
     */
    handleRequest<TUser>(error: unknown, user: TUser | false): TUser {
        if (error instanceof HttpException) throw error;
        if (error !== null && error !== undefined) {
            logger.warn(
                `OIDC login failed: ${error instanceof Error ? `${error.name}: ${error.message}` : 'unknown error'}`,
            );
            throw new AuthFlowException(OIDC_LOGIN_FAILED_MESSAGE, {
                reason: SignInFailureReason.PROVIDER_ERROR,
            });
        }
        if (user === false) {
            throw new AuthFlowException(OIDC_LOGIN_CANCELED_MESSAGE, {
                reason: SignInFailureReason.PROVIDER_DENIED,
            });
        }
        return user;
    }
}

/**
 * `OidcAuthGuard` for the callback, which also records a refused sign-in in
 * the audit log, as `SignInCallbackGuard` does for the other providers.
 */
@Injectable()
export class OidcCallbackGuard extends OidcAuthGuard {
    constructor(
        oidcLogin: OidcLoginService,
        private readonly authAudit: AuthAuditService,
    ) {
        super(oidcLogin);
    }

    override async canActivate(context: ExecutionContext): Promise<boolean> {
        try {
            return await super.canActivate(context);
        } catch (error) {
            if (!(error instanceof NotFoundException)) {
                await this.authAudit.recordSignInFailure(
                    Providers.OIDC,
                    error,
                    originOf(context.switchToHttp().getRequest<Request>()),
                );
            }
            throw error;
        }
    }
}
