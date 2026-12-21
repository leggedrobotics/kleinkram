import { signingKey } from '@/services/signing-keys';
import { setRequestCredential } from '@kleinkram/backend-common';
import {
    AuditCredentialKind,
    CookieNames,
    SessionKind,
} from '@kleinkram/shared';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { Request } from 'express';
import { Strategy } from 'passport-jwt';
import {
    AccessTokenPayload,
    SessionService,
} from '../../services/session.service';
import { UserDisabledException } from '../../types/user-disabled.exception';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
    constructor(private sessionService: SessionService) {
        super({
            jwtFromRequest: (request: Request) => {
                let token = null;
                // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
                if (request.cookies) {
                    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
                    token = request.cookies[CookieNames.AUTH_TOKEN];
                }
                return token as string | null;
            },
            ignoreExpiration: false,
            secretOrKey: signingKey('access-token'),
            algorithms: ['HS256'],
        });
    }

    /**
     * Every access token belongs to a session, and the session must still be
     * active, so revoking it (logout, "sign out" in the profile, an admin)
     * takes effect at once.
     */
    async validate(payload: Partial<AccessTokenPayload>) {
        if (
            typeof payload.sid !== 'string' ||
            typeof payload.uuid !== 'string'
        ) {
            throw new UnauthorizedException('Not an access token');
        }
        const session = await this.sessionService.findActiveForAccessToken({
            uuid: payload.uuid,
            sid: payload.sid,
        });
        if (session?.user === undefined) {
            // disabling ends every session; the client learns why
            if (await this.sessionService.isUserDisabled(payload.uuid)) {
                throw new UserDisabledException();
            }
            throw new UnauthorizedException('Session ended');
        }
        setRequestCredential({
            kind:
                session.kind === SessionKind.CLI
                    ? AuditCredentialKind.CLI_SESSION
                    : AuditCredentialKind.WEB_SESSION,
        });
        return { user: session.user, sessionUuid: session.uuid };
    }
}
