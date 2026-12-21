import { SignInFailureReason } from '@kleinkram/shared';
import { HttpStatus } from '@nestjs/common';
import { HttpException } from '@nestjs/common/exceptions/http.exception';

/** What the audit log records about a refused sign-in. */
export interface SignInFailure {
    reason: SignInFailureReason;
    /** the email the sign-in was for, if the provider shared one */
    email?: string | undefined;
    /** the account id at the provider */
    subject?: string | undefined;
    /** the existing user the sign-in was for */
    userUuid?: string | undefined;
}

export class AuthFlowException extends HttpException {
    constructor(
        message: string,
        readonly failure: SignInFailure = { reason: SignInFailureReason.OTHER },
    ) {
        super({ message }, HttpStatus.UNAUTHORIZED);
    }
}

/** The `error_state` the login page gets for a refused sign-in. */
export const loginErrorState = (exception: AuthFlowException): string =>
    exception.failure.reason === SignInFailureReason.USER_DISABLED
        ? 'user_disabled'
        : 'auth_flow_failed';
