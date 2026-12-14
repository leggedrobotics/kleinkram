import {
    externalUsersAllowed,
    isInternalLogin,
} from '@kleinkram/backend-common';
import { UserEntity } from '@kleinkram/backend-common/entities/user/user.entity';
import { AccessGroupConfig } from '@kleinkram/shared';
import { EntityManager } from 'typeorm';

/**
 * Whether the user may still sign in: with `allow_external_users: false`
 * in the access config, only users whose stored email and Google hosted
 * domain match an entry of `emails`. Every credential that acts for a
 * person (sessions on refresh, personal API keys on every request) asks
 * this, so a user who no longer qualifies loses all of them at once.
 */
export const userMaySignIn = async (
    manager: EntityManager,
    config: AccessGroupConfig,
    userUuid: string,
): Promise<boolean> => {
    if (externalUsersAllowed(config)) return true;
    const user = await manager.findOne(UserEntity, {
        where: { uuid: userUuid },
        relations: { account: true },
        select: {
            uuid: true,
            email: true,
            account: { uuid: true, hostedDomain: true },
        },
    });
    return isInternalLogin(config, {
        email: user?.email,
        googleHostedDomain: user?.account?.hostedDomain ?? null,
    });
};
