import {
    AuthenticatedRequest,
    AuthenticatedUser,
} from '@/endpoints/auth/auth.types';
import { UserService } from '@/services/user.service';
import { ApiKeyEntity } from '@kleinkram/backend-common';
import { KeyTypes, UserRole } from '@kleinkram/shared';
import {
    CanActivate,
    ExecutionContext,
    ForbiddenException,
    Injectable,
    UnauthorizedException,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';

@Injectable()
export class PublicGuard implements CanActivate {
    canActivate(): boolean {
        return true; // Always allow access
    }
}

/** Metadata key of {@link NoApiKeys}. */
export const API_KEYS_FORBIDDEN = 'apiKeysForbidden';

export class BaseGuard extends AuthGuard('jwt') {
    /**
     * The caller. `apiKey` is set for action keys only: a personal key acts
     * as its owner and comes as `personalKey`, so the guards check the owner's
     * rights, which the key's scope limits (see `key-scope.ts`).
     */
    async getUser(context: ExecutionContext): Promise<
        AuthenticatedUser & {
            request: AuthenticatedRequest;
            personalKey?: ApiKeyEntity;
        }
    > {
        const request = context
            .switchToHttp()
            .getRequest<AuthenticatedRequest>();
        // Defensive check: request.user may be undefined at runtime
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        if (!request.user) {
            await super.canActivate(context); // Ensure the user is authenticated first by reading JWT
        }

        const { user, apiKey } = request.user;
        // Defensive check: user may be undefined at runtime
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        if (!user) {
            throw new UnauthorizedException('User not logged in');
        }

        if (apiKey?.key_type === KeyTypes.PERSONAL) {
            const forbidden: unknown = Reflect.getMetadata(
                API_KEYS_FORBIDDEN,
                context.getHandler(),
            );
            if (forbidden === true) {
                throw new ForbiddenException('API keys cannot do this');
            }
            return { user, request, personalKey: apiKey };
        }
        return { user, apiKey, request };
    }

    /** Rejects every API key, for what only a signed-in user may do. */
    async getSignedInUser(
        context: ExecutionContext,
        message: string,
    ): Promise<AuthenticatedUser & { request: AuthenticatedRequest }> {
        const caller = await this.getUser(context);
        if (caller.apiKey || caller.personalKey) {
            throw new UnauthorizedException(message);
        }
        return caller;
    }
}

@Injectable()
export class LoggedInUserGuard extends BaseGuard {
    async canActivate(context: ExecutionContext): Promise<boolean> {
        await this.getUser(context); // Will throw if not logged in
        return true;
    }
}

@Injectable()
export class UserGuard extends BaseGuard {
    async canActivate(context: ExecutionContext): Promise<boolean> {
        await this.getSignedInUser(
            context,
            'API keys cannot access user only data',
        );
        return true;
    }
}

@Injectable()
export class UserOrPersonalKeyGuard extends BaseGuard {
    async canActivate(context: ExecutionContext): Promise<boolean> {
        const { apiKey } = await this.getUser(context);
        if (apiKey) {
            throw new UnauthorizedException(
                'Action keys cannot access this endpoint',
            );
        }
        return true;
    }
}

@Injectable()
export class AdminOnlyGuard extends BaseGuard {
    constructor(private userService: UserService) {
        super();
    }

    async canActivate(context: ExecutionContext): Promise<boolean> {
        const { user } = await this.getSignedInUser(
            context,
            'API keys are never admins',
        );

        const databaseUser = await this.userService.findOneByUUID(
            user.uuid,
            { role: true },
            {},
        );

        if (databaseUser.role !== UserRole.ADMIN) {
            throw new ForbiddenException('User is not an admin');
        }

        return true;
    }
}
