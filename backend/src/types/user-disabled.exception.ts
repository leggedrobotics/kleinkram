import { USER_DISABLED_ERROR_CODE } from '@kleinkram/shared';
import { UnauthorizedException } from '@nestjs/common';

export const USER_DISABLED_MESSAGE =
    'Your Kleinkram account is disabled. If you think this is a mistake, contact an administrator of this Kleinkram instance.';

/** A 401 whose body carries `code: user_disabled`. */
export class UserDisabledException extends UnauthorizedException {
    readonly code = USER_DISABLED_ERROR_CODE;

    constructor(message: string = USER_DISABLED_MESSAGE) {
        super(message);
    }
}
