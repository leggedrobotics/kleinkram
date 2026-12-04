import { appVersion } from '@/app-version';
import {
    CallHandler,
    ExecutionContext,
    Injectable,
    NestInterceptor,
} from '@nestjs/common';
import { Observable } from 'rxjs';

@Injectable()
export class AddVersionInterceptor implements NestInterceptor {
    /**
     *
     * Intercepts the request and adds the version of the application to the response headers.
     *
     * @param context
     * @param next
     */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        const response = context.switchToHttp().getResponse();

        // Set headers early, so they are included even if an error occurs

        // eslint-disable-next-line @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access
        response.header('kleinkram-version', appVersion);

        // eslint-disable-next-line @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access
        response.header(
            'Access-Control-Expose-Headers',
            'kleinkram-version, Date',
        );

        return next.handle();
    }
}
