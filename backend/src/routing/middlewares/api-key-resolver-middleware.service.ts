import { AuthenticatedUser } from '@/endpoints/auth/auth.types';
import {
    actionKeyGrantOf,
    keyScopeOf,
    runWithActionKey,
    runWithKeyScope,
} from '@/endpoints/auth/key-scope';
import { clientIp } from '@/routing/client-ip';
import { ApiKeyService } from '@/services/api-key.service';
import { UserService } from '@/services/user.service';
import { ApiKeyEntity, setRequestCredential } from '@kleinkram/backend-common';
import { AuditCredentialKind, CookieNames, KeyTypes } from '@kleinkram/shared';
import { Injectable, NestMiddleware } from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';
import logger from '../../logger';

const clientVersion = (request: Request): string | null => {
    const header = request.headers['kleinkram-client-version'];
    return typeof header === 'string' ? header : null;
};

/**
 * Resolves the user from the API key of the request. A request with a
 * personal key runs in the key's scope (see `key-scope.ts`) and is logged
 * for the key's activity view; one with an action key runs with the key's
 * grant on its mission.
 */
@Injectable()
export class APIKeyResolverMiddleware implements NestMiddleware {
    constructor(
        private readonly userService: UserService,
        private readonly apiKeyService: ApiKeyService,
    ) {}

    async use(
        request: Request,
        response: Response,
        next: NextFunction,
    ): Promise<void> {
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        if (request.cookies !== undefined) {
            const key: unknown = request.cookies[CookieNames.CLI_KEY];

            if (key !== undefined) {
                request.user = await this.userService.findUserByAPIKey(key);
            }
        }

        if (!request.user) {
            const headerKey: unknown = request.headers['x-api-key'];
            if (headerKey) {
                request.user =
                    await this.userService.findUserByAPIKey(headerKey);
            }
        }

        const apiKey = (request.user as AuthenticatedUser | undefined)?.apiKey;
        if (apiKey?.key_type === KeyTypes.ACTION) {
            setRequestCredential({ kind: AuditCredentialKind.ACTION_KEY });
            runWithActionKey(actionKeyGrantOf(apiKey), next);
            return;
        }
        if (apiKey?.key_type !== KeyTypes.PERSONAL) {
            next();
            return;
        }

        setRequestCredential({
            kind: AuditCredentialKind.PERSONAL_API_KEY,
            apiKey: { uuid: apiKey.uuid, name: apiKey.name ?? null },
        });
        this.recordUse(apiKey, request, response);
        runWithKeyScope(keyScopeOf(apiKey), next);
    }

    private recordUse(
        apiKey: ApiKeyEntity,
        request: Request,
        response: Response,
    ): void {
        const ip = clientIp(request);
        this.apiKeyService
            .recordUse(apiKey, ip, clientVersion(request))
            .catch((error: unknown) => {
                logger.error(
                    `Could not record the use of an API key: ${String(error)}`,
                );
            });
        response.once('close', () => {
            this.apiKeyService
                .recordRequest(apiKey, {
                    method: request.method,
                    url: request.originalUrl,
                    status: response.statusCode,
                    ip,
                })
                .catch((error: unknown) => {
                    logger.error(
                        `Could not log a request of an API key: ${String(error)}`,
                    );
                });
        });
    }
}
