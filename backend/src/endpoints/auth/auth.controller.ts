import { OutputDto } from '@/decorators';
import logger from '@/logger';
import { clientIp } from '@/routing/client-ip';
import { AuthAuditService, originOf } from '@/services/auth-audit.service';
import {
    EMAIL_CHANGED_DURING_LOGIN_MESSAGE,
    isNewAccount,
} from '@/services/auth.service';
import { loginRouteOf } from '@/services/oauth-login-state.service';
import {
    AccessTokenPayload,
    describeBrowser,
    InvalidSessionError,
    isSessionRefreshToken,
    SessionService,
} from '@/services/session.service';
import { AuthFlowException } from '@/types/auth-flow-exception';
import { USER_DISABLED_MESSAGE } from '@/types/user-disabled.exception';
import { AvailableProvidersDto } from '@kleinkram/api-dto';
import { SessionEntity } from '@kleinkram/backend-common/entities/auth/session.entity';
import { UserEntity } from '@kleinkram/backend-common/entities/user/user.entity';
import env from '@kleinkram/backend-common/environment';
import {
    CookieNames,
    Providers,
    SessionKind,
    SignInFailureReason,
    USER_DISABLED_ERROR_CODE,
} from '@kleinkram/shared';
import {
    Controller,
    Get,
    MethodNotAllowedException,
    Post,
    Req,
    Res,
    UseGuards,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { AuthGuard } from '@nestjs/passport';
import { Request, Response } from 'express';
import { UserOnly } from './roles.decorator';
import { SignInCallbackGuard } from './sign-in-callback.guard';

/** Name of the session and the device of a CLI that signed in through the browser. */
const CLI_BROWSER_LOGIN = 'klein (browser login)';

@Controller('auth')
export class AuthController {
    constructor(
        private readonly sessionService: SessionService,
        private readonly jwtService: JwtService,
        private readonly authAudit: AuthAuditService,
    ) {}

    @Get('available-providers')
    @OutputDto(null)
    getAvailableProviders(): AvailableProvidersDto {
        return {
            google: !!env.GOOGLE_CLIENT_ID && !!env.GOOGLE_CLIENT_SECRET,
            github: !!env.GITHUB_CLIENT_ID && !!env.GITHUB_CLIENT_SECRET,
            fakeOauth: env.VITE_USE_FAKE_OAUTH_FOR_DEVELOPMENT,
        };
    }

    @Get('github')
    @UseGuards(AuthGuard('github'))
    async githubAuth(): Promise<void> {
        // Initiates the GitHub OAuth flow
        // OAuth is handled by the AuthGuard
    }

    @Get('fake-oauth')
    @UseGuards(AuthGuard(Providers.FakeOAuth))
    async fakeOAuth(): Promise<void> {
        // Initiates the GitHub OAuth flow
        // OAuth is handled by the AuthGuard
    }

    @Get('google')
    @UseGuards(AuthGuard('google'))
    async googleAuth(): Promise<void> {
        // Initiates the Google OAuth flow
        // OAuth is handled by the AuthGuard
    }

    @Get('github/callback')
    @UseGuards(SignInCallbackGuard(Providers.GITHUB))
    @OutputDto(null)
    async githubAuthCallback(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        @Req() request: any,
        @Res() response: Response,
    ): Promise<void> {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
        await this.handleAuthRedirect(Providers.GITHUB, request, response);
    }

    @Get('google/callback')
    @UseGuards(SignInCallbackGuard(Providers.GOOGLE))
    @OutputDto(null)
    async googleAuthRedirect(
        @Req() request: Request,
        @Res() response: Response,
    ): Promise<void> {
        await this.handleAuthRedirect(Providers.GOOGLE, request, response);
    }

    @Get('fake-oauth/callback')
    @UseGuards(SignInCallbackGuard(Providers.FakeOAuth))
    @OutputDto(null)
    async fakeOAuthAuthRedirect(
        @Req() request: Request,
        @Res() response: Response,
    ): Promise<void> {
        if (!env.VITE_USE_FAKE_OAUTH_FOR_DEVELOPMENT)
            throw new MethodNotAllowedException();
        await this.handleAuthRedirect(Providers.FakeOAuth, request, response);
    }

    private async handleAuthRedirect(
        provider: Providers,
        @Req() request: Request,
        @Res() response: Response,
    ): Promise<void> {
        const user = request.user as UserEntity;
        // where the login ends was stored when it started (the CLI asks for
        // its local callback port, the token page or a fake-oauth test
        // login); the `state` the provider sends back is only a random key
        const route = loginRouteOf(request);
        const isCli = route.kind !== 'web';
        const browser = describeBrowser(request.headers['user-agent']);
        const { tokens: token, session } = await this.sessionService.create(
            user,
            isCli
                ? {
                      kind: SessionKind.CLI,
                      name: CLI_BROWSER_LOGIN,
                      ip: clientIp(request),
                  }
                : {
                      kind: SessionKind.WEB,
                      ...browser,
                      ip: clientIp(request),
                  },
        );
        const origin = originOf(request);
        const refusal = await this.sessionService.confirmLogin(
            session,
            user.email,
        );
        if (refusal !== undefined) {
            logger.info(
                `Refused login of user ${user.uuid}: ${refusal === 'disabled' ? 'disabled' : 'email changed'} during the login`,
            );
            const refused =
                refusal === 'disabled'
                    ? new AuthFlowException(USER_DISABLED_MESSAGE, {
                          reason: SignInFailureReason.USER_DISABLED,
                          email: user.email,
                          userUuid: user.uuid,
                      })
                    : new AuthFlowException(
                          EMAIL_CHANGED_DURING_LOGIN_MESSAGE,
                          {
                              reason: SignInFailureReason.EMAIL_CHANGED_DURING_SIGN_IN,
                              email: user.email,
                              userUuid: user.uuid,
                          },
                      );
            await this.authAudit.recordSignInFailure(provider, refused, origin);
            throw refused;
        }
        await this.authAudit.recordSignIn(
            user,
            {
                method: provider,
                client: isCli ? SessionKind.CLI : SessionKind.WEB,
                device: isCli
                    ? CLI_BROWSER_LOGIN
                    : `${browser.name ?? 'Unknown browser'} on ${browser.platform ?? 'an unknown platform'}`,
                sessionUuid: session.uuid,
                newAccount: isNewAccount(user),
            },
            origin,
        );

        if (route.kind === 'cli-legacy-port') {
            response.redirect(
                `http://localhost:8000/cli/callback?${CookieNames.AUTH_TOKEN}=${token[CookieNames.AUTH_TOKEN]}&${CookieNames.REFRESH_TOKEN}=${token[CookieNames.REFRESH_TOKEN]}`,
            );
            return;
        }

        if (route.kind === 'cli-port') {
            const nonce =
                route.nonce === undefined ? '' : `&nonce=${route.nonce}`;
            response.redirect(
                `http://localhost:${String(route.port)}/cli/callback?${CookieNames.AUTH_TOKEN}=${token[CookieNames.AUTH_TOKEN]}&${CookieNames.REFRESH_TOKEN}=${token[CookieNames.REFRESH_TOKEN]}${nonce}`,
            );
            return;
        }

        if (route.kind === 'cli-no-redirect') {
            const authToken = token[CookieNames.AUTH_TOKEN];
            const refreshToken = token[CookieNames.REFRESH_TOKEN];
            response.status(200).send(`
        <html>
        <head>
            <title>Authentication Successful</title>
            <style>
                body { font-family: Arial, sans-serif; padding: 40px; line-height: 1.6; }
                .token { background-color: #f4f4f4; padding: 10px; border: 1px solid #ddd; word-wrap: break-word; }
                button { cursor: pointer; margin: 10px 0; padding: 10px 20px; background-color: #4CAF50; color: white; border: none; border-radius: 4px; }
                button:hover { background-color: #45a049; }
                h1 { color: #4CAF50; }
                h2 { color: #333; }
            </style>
        </head>
        <body>
            <h1>Authentication Successful</h1>
            <p>Please copy your tokens from below and paste them back into your application.</p>

            <h2>Authentication Token</h2>
            <div class="token" id="authToken">${authToken}</div>
            <button onclick="copyToClipboard('authToken')">Copy Authentication Token</button>

            <h2>Refresh Token</h2>
            <div class="token" id="refreshToken">${refreshToken}</div>
            <button onclick="copyToClipboard('refreshToken')">Copy Refresh Token</button>

            <script>
                function copyToClipboard(elementId) {
                    var copyText = document.getElementById(elementId);
                    var textArea = document.createElement('textarea');
                    textArea.value = copyText.textContent;
                    document.body.appendChild(textArea);
                    textArea.select();
                    document.execCommand('Copy');
                    textArea.remove();
                }
            </script>
        </body>
        </html>
            `);
            return;
        }

        setAuthCookie(response, token[CookieNames.AUTH_TOKEN]);
        setRefreshCookie(response, token[CookieNames.REFRESH_TOKEN], session);
        response.redirect(`${env.FRONTEND_URL}/landing`);
    }

    @Get('validate-token')
    @UserOnly()
    @OutputDto(null)
    validateToken(@Res() response: Response): void {
        // If we reach here, the token is valid
        response.status(200).json({ message: 'Token is valid' });
    }

    @Post('refresh-token')
    @OutputDto(null)
    async refreshToken(@Req() request: Request, @Res() response: Response) {
        const refreshToken: unknown =
            request.cookies[CookieNames.REFRESH_TOKEN];
        if (typeof refreshToken !== 'string' || refreshToken === '') {
            return response
                .status(401)
                .json({ message: 'Refresh token not found' });
        }

        if (isSessionRefreshToken(refreshToken)) {
            const clientVersion = request.headers['kleinkram-client-version'];
            try {
                const result = await this.sessionService.refresh(
                    refreshToken,
                    typeof clientVersion === 'string'
                        ? clientVersion
                        : undefined,
                    clientIp(request),
                );
                setAuthCookie(response, result.tokens[CookieNames.AUTH_TOKEN]);
                if (result.rotated) {
                    setRefreshCookie(
                        response,
                        result.tokens[CookieNames.REFRESH_TOKEN],
                        result.session,
                    );
                }
                return response
                    .status(200)
                    .json({ message: 'Token refreshed' });
            } catch (error) {
                if (!(error instanceof InvalidSessionError)) throw error;
                clearAuthCookies(response);
                return response.status(401).json(
                    error.userDisabled
                        ? {
                              message: USER_DISABLED_MESSAGE,
                              code: USER_DISABLED_ERROR_CODE,
                          }
                        : { message: 'Session ended, please log in again' },
                );
            }
        }

        return response.status(401).json({ message: 'Invalid refresh token' });
    }

    /**
     * Ends the current session on the server (not only in this browser or
     * CLI) and clears the cookies.
     */
    @Post('logout')
    @OutputDto(null)
    async logout(
        @Req() request: Request,
        @Res() response: Response,
    ): Promise<void> {
        const refreshToken: unknown =
            request.cookies[CookieNames.REFRESH_TOKEN];

        const accessToken: unknown = request.cookies[CookieNames.AUTH_TOKEN];

        let ended: { uuid: string; userUuid: string } | null = null;
        if (
            typeof refreshToken === 'string' &&
            isSessionRefreshToken(refreshToken)
        ) {
            ended =
                await this.sessionService.revokeByRefreshToken(refreshToken);
        }
        if (ended === null && typeof accessToken === 'string') {
            let payload: AccessTokenPayload | undefined;
            try {
                payload = this.jwtService.verify<AccessTokenPayload>(
                    accessToken,
                    { ignoreExpiration: true },
                );
            } catch {
                // not a token of ours, nothing to end
            }
            if (
                payload?.sid !== undefined &&
                (await this.sessionService.revoke(
                    payload.sid,
                    'logout',
                    payload.uuid,
                ))
            ) {
                ended = { uuid: payload.sid, userUuid: payload.uuid };
            }
        }
        if (ended !== null) {
            await this.authAudit.recordSignOut(
                ended.userUuid,
                ended.uuid,
                originOf(request),
            );
        }

        clearAuthCookies(response);
        response.status(200).json({ message: 'Logged out' });
    }
}

const COOKIE_BASE = {
    // browsers accept secure cookies on http://localhost, so this also
    // works in local development
    secure: true,
    sameSite: 'strict' as const,
};

function setAuthCookie(response: Response, token: string): void {
    response.cookie(CookieNames.AUTH_TOKEN, token, {
        ...COOKIE_BASE,
        httpOnly: false,
    });
}

function setRefreshCookie(
    response: Response,
    token: string,
    session: SessionEntity,
): void {
    response.cookie(CookieNames.REFRESH_TOKEN, token, {
        ...COOKIE_BASE,
        httpOnly: true,
        expires: session.expiresAt,
    });
}

function clearAuthCookies(response: Response): void {
    response.cookie(CookieNames.AUTH_TOKEN, '', {
        ...COOKIE_BASE,
        httpOnly: false,
        expires: new Date(0),
    });
    response.cookie(CookieNames.REFRESH_TOKEN, '', {
        ...COOKIE_BASE,
        httpOnly: true,
        expires: new Date(0),
    });
}
