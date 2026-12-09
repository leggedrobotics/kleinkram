import { AuthService } from '@/services/auth.service';
import {
    loginStateOptions,
    OAuthLoginStateService,
} from '@/services/oauth-login-state.service';
import {
    checkIdToken,
    discoveryUrl,
    isAllowedProviderUrl,
    OIDC_LOGIN_FAILED_MESSAGE,
    OidcConfigurationError,
    OidcProfile,
    OidcProviderMetadata,
    OidcSettings,
    parseProviderMetadata,
    profileFromUserinfo,
} from '@/services/oidc';
import { AuthFlowException } from '@/types/auth-flow-exception';
import { UserEntity } from '@kleinkram/backend-common/entities/user/user.entity';
import env from '@kleinkram/backend-common/environment';
import { Providers } from '@kleinkram/shared';
import {
    ExecutionContext,
    Injectable,
    NotFoundException,
    OnApplicationBootstrap,
} from '@nestjs/common';
import { AuthGuard, PassportStrategy } from '@nestjs/passport';
import type { Request } from 'express';
import { Strategy as OAuth2Strategy, StateStore } from 'passport-oauth2';
import logger from '../../logger';

const HTTP_TIMEOUT_MS = 10_000;

export const OIDC_UNAVAILABLE_MESSAGE =
    'The login provider is not reachable. Please try again later or contact your administrator.';

/** the settings from the environment; `undefined` if OIDC login is off */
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
    return {
        issuer,
        clientId,
        clientSecret,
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
    issuer: string,
): Promise<OidcProviderMetadata> => {
    if (!isAllowedProviderUrl(issuer)) {
        throw new OidcConfigurationError(
            'OIDC_ISSUER must be an https address (http only on localhost)',
        );
    }
    return parseProviderMetadata(await fetchJson(discoveryUrl(issuer)), issuer);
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
export class OidcLoginService implements OnApplicationBootstrap {
    private registered: Promise<void> | undefined;

    constructor(
        private readonly authService: AuthService,
        private readonly oauthLoginState: OAuthLoginStateService,
    ) {}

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
            metadata = await discoverProvider(settings.issuer);
        } catch (error) {
            logger.error(
                `OIDC discovery for ${settings.issuer} failed: ${String(error)}`,
            );
            throw new AuthFlowException(OIDC_UNAVAILABLE_MESSAGE);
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
}
