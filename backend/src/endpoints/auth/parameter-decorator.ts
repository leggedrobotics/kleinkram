import { ApiKeyEntity } from '@kleinkram/backend-common';
import { UserEntity } from '@kleinkram/backend-common/entities/user/user.entity';
import { KeyTypes } from '@kleinkram/shared';
import { createParamDecorator, ExecutionContext } from '@nestjs/common';

/**
 * Decorator to get the user from the request.
 *
 * Throws an error if the user is not authenticated.
 *
 */
export const AddUser = createParamDecorator((_, context: ExecutionContext) => {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
    const request = context.switchToHttp().getRequest();

    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
    if (request.user === undefined || request.user === null) {
        throw new Error('User not authenticated');
    }

    // eslint-disable-next-line @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-member-access
    return request.user;
});

export interface AuthHeader {
    user: UserEntity;
    apiKey?: ApiKeyEntity;
    /** the login session of the access token, missing for API keys */
    sessionUuid?: string;
}

/**
 * The action key of the request. A personal key is left out: it acts as its
 * owner, limited by its scope (see `key-scope.ts`), not by one mission.
 */
export const actionKeyOf = (auth: AuthHeader): ApiKeyEntity | undefined =>
    auth.apiKey?.key_type === KeyTypes.ACTION ? auth.apiKey : undefined;
