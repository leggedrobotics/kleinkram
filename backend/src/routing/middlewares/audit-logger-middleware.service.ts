import { AuthHeader } from '@/endpoints/auth/parameter-decorator';
import { ActionService } from '@/services/action.service';
import { Injectable, NestMiddleware } from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';
import logger from '../../logger';

/** `GET /files/:uuid/download`; the size of the file goes into the entry. */
const DOWNLOAD_ROUTE =
    /^\/files\/(?<fileUuid>[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})\/download(?:\?|$)/i;

/**
 * Records every request an action makes with its API key in the action's
 * audit log, whether the key came as a cookie or in the `x-api-key` header.
 *
 * Runs after {@link APIKeyResolverMiddleware}, so the key it resolved is on
 * the request; a request without a key has no `request.user` yet.
 */
@Injectable()
export class AuditLoggerMiddleware implements NestMiddleware {
    constructor(private actionService: ActionService) {}

    use(request: Request, _: Response, next: NextFunction): void {
        // The request continues to the controller while the entry is written.
        next();

        const actionUuid = (request.user as AuthHeader | undefined)?.apiKey
            ?.action?.uuid;
        if (actionUuid === undefined) return;

        const auditLog = {
            method: request.method,
            url: request.originalUrl,
            message: '',
        };

        const fileUuid =
            request.method === 'GET'
                ? DOWNLOAD_ROUTE.exec(request.originalUrl)?.groups?.fileUuid
                : undefined;

        this.actionService
            .writeAuditLog(actionUuid, auditLog, fileUuid)
            .catch((error: unknown) => {
                logger.error('Failed to write audit log', error);
            });
    }
}
