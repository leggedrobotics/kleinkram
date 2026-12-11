import { AuthAuditService, originOf } from '@/services/auth-audit.service';
import { Providers } from '@kleinkram/shared';
import {
    CanActivate,
    ExecutionContext,
    Injectable,
    mixin,
    Type,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import type { Request } from 'express';

/**
 * passport's guard for the callback of an OAuth provider, which also records
 * a refused sign-in in the audit log: a login that did not start in this
 * browser, a denial or error at the provider, or an account Kleinkram does
 * not let in.
 */
export const SignInCallbackGuard = (provider: Providers): Type<CanActivate> => {
    @Injectable()
    class Guard extends AuthGuard(provider) {
        constructor(private readonly authAudit: AuthAuditService) {
            super();
        }

        override async canActivate(
            context: ExecutionContext,
        ): Promise<boolean> {
            try {
                return (await super.canActivate(context)) as boolean;
            } catch (error) {
                await this.authAudit.recordSignInFailure(
                    provider,
                    error,
                    originOf(context.switchToHttp().getRequest<Request>()),
                );
                throw error;
            }
        }
    }
    return mixin(Guard);
};
