import { AuthGuardService } from '@/endpoints/auth/auth-guard.service';
import {
    ExecutionContext,
    Injectable,
    UnauthorizedException,
} from '@nestjs/common';
import { BaseGuard } from './base.guards';

interface AccessGroupParameters {
    projectAccessUUID?: string;
    uuid?: string;
}

@Injectable()
export class CanEditGroupByGroupUuid extends BaseGuard {
    constructor(private authGuardService: AuthGuardService) {
        super();
    }

    async canActivate(context: ExecutionContext): Promise<boolean> {
        const { user, apiKey, request } = await this.getUser(context);

        if (apiKey) {
            throw new UnauthorizedException(
                'CLI Keys cannot check access group creator',
            );
        }

        // Every route using this guard addresses the access group through the
        // route parameter (`/access-groups/:uuid/...`); the body is never read.
        const params = request.params as AccessGroupParameters | undefined;
        const aguUUID = params?.uuid;

        if (!aguUUID) {
            return false; // Deny access if UUID not provided
        }

        return this.authGuardService.canEditAccessGroupByGroupUuid(
            user,
            aguUUID,
        );
    }
}
