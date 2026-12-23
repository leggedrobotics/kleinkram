import { setVersionHeaders } from '@/routing/client-version';
import {
    CallHandler,
    ExecutionContext,
    Injectable,
    NestInterceptor,
} from '@nestjs/common';
import { Response } from 'express';
import { Observable } from 'rxjs';

@Injectable()
export class AddVersionInterceptor implements NestInterceptor {
    /**
     * Adds the API version and the oldest client version it accepts to the
     * response headers. Set before the handler runs, so they are included
     * even if an error occurs.
     */
    intercept(
        context: ExecutionContext,
        next: CallHandler,
    ): Observable<unknown> {
        setVersionHeaders(context.switchToHttp().getResponse<Response>());
        return next.handle();
    }
}
