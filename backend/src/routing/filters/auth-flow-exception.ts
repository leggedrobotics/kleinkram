import {
    AuthFlowException,
    loginErrorState,
} from '@/types/auth-flow-exception';
import { ArgumentsHost, Catch, ExceptionFilter } from '@nestjs/common';
import { Response } from 'express';
import logger from '../../logger';

@Catch(AuthFlowException)
export class AuthFlowExceptionRedirectFilter implements ExceptionFilter {
    frontendUrl: string;

    constructor() {
        logger.debug('AuthFlowExceptionRedirectFilter created');

        const frontendUrl = process.env.FRONTEND_URL;
        if (frontendUrl === undefined) {
            throw new Error('FRONTEND_URL env var not set');
        }

        this.frontendUrl = frontendUrl;
    }

    public catch(exception: AuthFlowException, host: ArgumentsHost): void {
        const context = host.switchToHttp();
        const response = context.getResponse<Response>();
        logger.debug(`Redirecting to login with error: ${exception.message}`);
        const redirectUrl = `${this.frontendUrl}/login?error_state=${loginErrorState(exception)}&error_msg=${encodeURIComponent(exception.message)}`;
        response.redirect(302, redirectUrl);
    }
}
