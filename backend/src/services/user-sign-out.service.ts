import {
    AuthAuditService,
    type RequestOrigin,
} from '@/services/auth-audit.service';
import { SessionService } from '@/services/session.service';
import { SystemAuditLogService } from '@/services/system-audit-log.service';
import type { SignedOutDto } from '@kleinkram/api-dto';
import { ApiKeyEntity, UserEntity } from '@kleinkram/backend-common';
import { KeyTypes, SystemEventType } from '@kleinkram/shared';
import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';

export interface SignOutOptions {
    /** `user` when users sign themselves out, `admin` when an admin does. */
    reason: 'user' | 'admin';
    /** The session that stays, when users sign out their other sessions. */
    keepSessionUuid?: string | undefined;
    revokeApiKeys: boolean;
    origin: RequestOrigin;
}

/**
 * Signs a user out everywhere: ends the sessions and, if asked, revokes the
 * personal API keys, in one transaction so neither half stays behind.
 */
@Injectable()
export class UserSignOutService {
    constructor(
        @InjectDataSource() private readonly dataSource: DataSource,
        private readonly sessionService: SessionService,
        private readonly systemAuditLogService: SystemAuditLogService,
        private readonly authAudit: AuthAuditService,
    ) {}

    async signOut(
        actor: UserEntity,
        userUuid: string,
        options: SignOutOptions,
    ): Promise<SignedOutDto> {
        const { sessionCount, apiKeyCount } = await this.dataSource.transaction(
            async (manager) => {
                // a personal key created during the sign-out waits for this
                // lock and then finds its session ended; it leaves the key
                // share lock free that the audit events of a key rename or
                // revocation take on their user while holding the key row
                await manager.findOne(UserEntity, {
                    where: { uuid: userUuid },
                    select: { uuid: true },
                    lock: { mode: 'for_no_key_update' },
                });
                return {
                    sessionCount: await this.sessionService.revokeAllOfUser(
                        userUuid,
                        options.reason,
                        options.keepSessionUuid,
                        manager,
                    ),
                    apiKeyCount: options.revokeApiKeys
                        ? await this.revokePersonalApiKeys(
                              manager,
                              actor,
                              userUuid,
                          )
                        : 0,
                };
            },
        );
        await this.authAudit.recordSessionsRevoked(
            actor.uuid,
            userUuid,
            options.reason,
            sessionCount,
            options.origin,
            options.revokeApiKeys ? apiKeyCount : undefined,
        );
        return { success: true, sessionCount, apiKeyCount };
    }

    /**
     * Revokes the personal keys of the user that still work. Expired keys
     * keep their status, and action keys end with their runs.
     */
    async revokePersonalApiKeys(
        manager: EntityManager,
        actor: UserEntity,
        userUuid: string,
    ): Promise<number> {
        const result = await manager
            .createQueryBuilder()
            .update(ApiKeyEntity)
            .set({ deletedAt: () => 'now()' })
            .where('"userUuid" = :userUuid', { userUuid })
            .andWhere('key_type = :type', { type: KeyTypes.PERSONAL })
            .andWhere('"deletedAt" IS NULL')
            .andWhere('"expiresAt" > now()')
            .returning(['uuid', 'name', 'displayHint'])
            .execute();
        const revoked = result.raw as {
            uuid: string;
            name: string | null;
            displayHint: string;
        }[];
        if (revoked.length === 0) return 0;

        const owner =
            actor.uuid === userUuid
                ? undefined
                : await manager.findOne(UserEntity, {
                      where: { uuid: userUuid },
                      select: { uuid: true, name: true },
                  });
        for (const key of revoked) {
            await this.systemAuditLogService.recordApiKeyEvent(
                SystemEventType.API_KEY_REVOKED,
                actor,
                {
                    apiKeyUuid: key.uuid,
                    name: key.name ?? '',
                    displayHint: key.displayHint,
                    ...(owner
                        ? { userUuid: owner.uuid, userName: owner.name }
                        : {}),
                },
                manager,
            );
        }
        return revoked.length;
    }
}
