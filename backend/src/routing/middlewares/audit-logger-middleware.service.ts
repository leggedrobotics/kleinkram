import { AuthHeader } from '@/endpoints/auth/parameter-decorator';
import { ActionService } from '@/services/action.service';
import { Injectable, NestMiddleware } from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';
import logger from '../../logger';

const DOWNLOADED_VERSION = 'downloadedVersionUuid';

/**
 * Marks the response as a download of this file version, whose size then goes
 * into the audit entry of an action.
 */
export const recordDownloadedVersion = (
    response: Response,
    versionUuid: string,
): void => {
    response.locals[DOWNLOADED_VERSION] = versionUuid;
};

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
            // Written once the response is out, when the handler has recorded
            // what it served.
            response.once('close', () => {
                this.record(actionUuid, request, response);
            });
        }
        next();
    }

    private record(
        actionUuid: string,
        request: Request,
        response: Response,
    ): void {
        const auditLog = {
            method: request.method,
            url: request.originalUrl,
            message: '',
        };

        this.actionService
            .writeAuditLog(actionUuid, auditLog, downloadedVersion(response))
            .catch((error: unknown) => {
                logger.error('Failed to write audit log', error);
            });
    }
}

const downloadedVersion = (response: Response): string | undefined => {
    if (response.statusCode >= 400) return undefined;
    const versionUuid: unknown = response.locals[DOWNLOADED_VERSION];
    return typeof versionUuid === 'string' ? versionUuid : undefined;
};
