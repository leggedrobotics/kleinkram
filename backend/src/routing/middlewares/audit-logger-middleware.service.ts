import { AuthHeader } from '@/endpoints/auth/parameter-decorator';
import { ActionService, AuditedDownload } from '@/services/action.service';
import { Injectable, NestMiddleware } from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';
import logger from '../../logger';

/** `GET /files/:uuid/download`; the downloaded size goes into the entry. */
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

    use(request: Request, response: Response, next: NextFunction): void {
        const actionUuid = (request.user as AuthHeader | undefined)?.apiKey
            ?.action?.uuid;
        if (actionUuid !== undefined) {
            // Written once the response is out: only a granted download may
            // put details of the file into a log the action can read.
            response.once('close', () => {
                this.record(actionUuid, request, response.statusCode);
            });
        }
        next();
    }

    private record(
        actionUuid: string,
        request: Request,
        statusCode: number,
    ): void {
        const auditLog = {
            method: request.method,
            url: request.originalUrl,
            message: '',
        };

        this.actionService
            .writeAuditLog(
                actionUuid,
                auditLog,
                statusCode < 400 ? grantedDownload(request) : undefined,
            )
            .catch((error: unknown) => {
                logger.error('Failed to write audit log', error);
            });
    }
}

const grantedDownload = (request: Request): AuditedDownload | undefined => {
    if (request.method !== 'GET') return undefined;
    const fileUuid = DOWNLOAD_ROUTE.exec(request.originalUrl)?.groups?.fileUuid;
    if (fileUuid === undefined) return undefined;
    const { versionUuid } = request.query;
    return {
        fileUuid,
        versionUuid: typeof versionUuid === 'string' ? versionUuid : undefined,
    };
};
