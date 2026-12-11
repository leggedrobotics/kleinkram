import { runInRequestContext } from '@kleinkram/backend-common';
import { Injectable, NestMiddleware } from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';

/**
 * Gives every request a context of its own, which authentication fills in
 * and the audit log reads (see `request-context.ts`). Runs before every
 * other middleware.
 */
@Injectable()
export class RequestContextMiddleware implements NestMiddleware {
    use(_request: Request, _response: Response, next: NextFunction): void {
        runInRequestContext(next);
    }
}
