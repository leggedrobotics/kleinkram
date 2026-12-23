import { SessionService } from '@/services/session.service';
import { SystemAuditLogService } from '@/services/system-audit-log.service';
import { UserSignOutService } from '@/services/user-sign-out.service';
import {
    AccountEntity,
    AffiliationGroupService,
    externalUsersAllowed,
    isInternalLogin,
    UserEntity,
} from '@kleinkram/backend-common';
import { AccessGroupConfig } from '@kleinkram/shared';
import {
    BadRequestException,
    ConflictException,
    Injectable,
    NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, QueryFailedError } from 'typeorm';
import logger from '../logger';

/** Postgres error code of a unique constraint violation */
const UNIQUE_VIOLATION = '23505';

/**
 * Changes the email of a user on behalf of an admin. The email decides the
 * affiliation groups and must stay verified with the login provider, so a
 * wrong or stale address can otherwise only be fixed in the database.
 */
@Injectable()
export class UserEmailService {
    constructor(
        @InjectDataSource() private readonly dataSource: DataSource,
        private readonly affiliationGroupService: AffiliationGroupService,
        private readonly systemAuditLogService: SystemAuditLogService,
        private readonly sessionService: SessionService,
        private readonly configService: ConfigService,
        private readonly userSignOutService: UserSignOutService,
    ) {}

    private get accessConfig(): AccessGroupConfig {
        return this.configService.getOrThrow<AccessGroupConfig>('accessConfig');
    }

    /**
     * Sets the email of a user, moves the user into the affiliation groups of
     * the new address (and out of the others), records the change in the
     * audit log, signs the user out everywhere and revokes the personal API
     * keys: they were made by the person behind the old address.
     */
    async changeEmail(
        admin: UserEntity,
        userUuid: string,
        requestedEmail: string,
    ): Promise<void> {
        const email = requestedEmail.trim();
        if (userUuid === admin.uuid) {
            // a typo would sign the admin out with no way back in
            throw new BadRequestException(
                'Admins cannot change their own email. Ask another admin.',
            );
        }
        const config = this.accessConfig;

        try {
            await this.dataSource.transaction(async (manager) => {
                const users = manager.getRepository(UserEntity);
                const user = await users.findOne({
                    where: { uuid: userUuid },
                    select: { uuid: true, name: true, email: true },
                    // see UserSignOutService.signOut
                    lock: { mode: 'for_no_key_update' },
                });
                if (!user) throw new NotFoundException('User not found');
                if (!externalUsersAllowed(config)) {
                    // sessions check the email with the hosted domain of the
                    // last Google login
                    const account = await manager.findOne(AccountEntity, {
                        where: { user: { uuid: userUuid } },
                        select: { uuid: true, hostedDomain: true },
                    });
                    const login = {
                        email,
                        googleHostedDomain: account?.hostedDomain ?? null,
                    };
                    if (!isInternalLogin(config, login)) {
                        throw new BadRequestException(
                            'This instance only accepts users with an email address of an allowed domain.',
                        );
                    }
                }
                const previous = user.email ?? '';
                if (previous.toLowerCase() === email.toLowerCase()) {
                    throw new BadRequestException(
                        'The user already has this email address.',
                    );
                }
                const taken = await users
                    .createQueryBuilder('user')
                    .where('LOWER(user.email) = LOWER(:email)', { email })
                    .andWhere('user.uuid != :uuid', { uuid: userUuid })
                    .getExists();
                if (taken) {
                    throw new ConflictException(
                        'Another user already has this email address.',
                    );
                }

                await this.affiliationGroupService.syncUserAffiliationGroups(
                    config,
                    userUuid,
                    email,
                    manager,
                );
                await this.systemAuditLogService.recordUserEmailChange(
                    admin,
                    { uuid: user.uuid, name: user.name },
                    previous,
                    email,
                    manager,
                );
                await this.sessionService.revokeAllOfUser(
                    userUuid,
                    'admin',
                    undefined,
                    manager,
                );
                await this.userSignOutService.revokePersonalApiKeys(
                    manager,
                    admin,
                    userUuid,
                );
                // Changing a unique column takes the full row lock, which
                // waits for the key share locks of audit events; taken last,
                // once the key rows are locked, it waits for no lock that
                // waits on this transaction.
                // The column is `update: false`, which keeps every other save
                // from changing the address; this is the one place that may.
                await manager.query(
                    'UPDATE "user" SET email = $1, "updatedAt" = now() WHERE uuid = $2',
                    [email, userUuid],
                );
            });
        } catch (error: unknown) {
            if (
                error instanceof QueryFailedError &&
                (error.driverError as { code?: string }).code ===
                    UNIQUE_VIOLATION
            ) {
                throw new ConflictException(
                    'Another user already has this email address.',
                );
            }
            throw error;
        }

        logger.info(
            `Admin ${admin.uuid} changed the email of user ${userUuid}`,
        );
    }
}
