import { AuthenticatedUser } from '@/endpoints/auth/auth.types';
import { keyScopeOf, runWithKeyScope } from '@/endpoints/auth/key-scope';
import { ApiKeyService } from '@/services/api-key.service';
import { UserService } from '@/services/user.service';
import { ApiKeyEntity } from '@kleinkram/backend-common';
import { CookieNames, KeyTypes } from '@kleinkram/shared';
import { Injectable, NestMiddleware } from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';
import logger from '../../logger';

/**
 * The client address. The last `X-Forwarded-For` entry is the one the proxy
 * in front of Kleinkram added; the entries before it come from the client.
 */
const clientIp = (request: Request): string | null => {
    const forwarded = request.headers['x-forwarded-for'];
    const list = Array.isArray(forwarded) ? forwarded.join(',') : forwarded;
    const entries = (list ?? '')
        .split(',')
        .map((entry) => entry.trim())
        .filter((entry) => entry !== '');
    const ip = entries.at(-1) ?? request.socket.remoteAddress ?? null;
    // a dual-stack socket reports IPv4 clients as `::ffff:10.0.0.1`
    return ip?.replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/, '') ?? null;
};

const clientVersion = (request: Request): string | null => {
    const header = request.headers['kleinkram-client-version'];
    return typeof header === 'string' ? header : null;
};

/**
 * Resolves the user from the API key of the request. A request with a
 * personal key runs in the key's scope (see `key-scope.ts`) and is logged
 * for the key's activity view.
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
        if (apiKey?.key_type !== KeyTypes.PERSONAL) {
            next();
            return;
        }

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
