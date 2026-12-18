import { clientIp } from '@/routing/client-ip';
import {
    runWithRequestOrigin,
    truncateUserAgent,
} from '@kleinkram/backend-common';
import { Injectable, NestMiddleware } from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';

/** Makes the client address and user agent available to the audit log. */
@Injectable()
export class RequestOriginMiddleware implements NestMiddleware {
    use(request: Request, _response: Response, next: NextFunction): void {
        runWithRequestOrigin(
            {
                ipAddress: clientIp(request),
                userAgent: truncateUserAgent(request.headers['user-agent']),
            },
            next,
        );
    }
}
