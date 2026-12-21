import { AccessGroupEventType } from '@kleinkram/shared';
import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { AccessGroupEventEntity } from '../entities/auth/access-group-event.entity';
import { AccessGroupEntity } from '../entities/auth/access-group.entity';
import { UserEntity } from '../entities/user/user.entity';
import { currentRequestOrigin } from './request-origin-context';

const MAX_ACCESS_GROUP_LOGS = 1000;

@Injectable()
export class AccessGroupAuditService {
    private readonly logger = new Logger(AccessGroupAuditService.name);

    constructor(
        @InjectRepository(AccessGroupEventEntity)
        private readonly eventRepo: Repository<AccessGroupEventEntity>,
        @InjectRepository(AccessGroupEntity)
        private readonly groupRepo: Repository<AccessGroupEntity>,
    ) {}

    async log(
        accessGroupUuid: string,
        action: AccessGroupEventType,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        details: Record<string, any>,
        actor?: UserEntity,
    ): Promise<void> {
        try {
            const group = await this.groupRepo.findOne({
                where: { uuid: accessGroupUuid },
            });

            if (!group) {
                this.logger.warn(
                    `Cannot log event: Access group ${accessGroupUuid} not found`,
                );
                return;
            }

            await this.logWith(
                this.eventRepo.manager,
                group,
                action,
                details,
                actor,
            );
        } catch (databaseError) {
            // Fail-safe: Don't crash the main request if audit logging fails
            this.logger.error(
                `Failed to save audit log for group ${accessGroupUuid} / action ${action}: ${String(databaseError)}`,
            );
        }
    }

    /**
     * Writes the event with `manager`, so it is saved or rolled back together
     * with the change it describes. Errors are passed on.
     */
    async logWith(
        manager: EntityManager,
        group: AccessGroupEntity,
        action: AccessGroupEventType,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        details: Record<string, any>,
        actor?: UserEntity,
    ): Promise<void> {
        const event = manager.create(AccessGroupEventEntity, {
            type: action,
            details,
            accessGroup: group,
            groupName: group.name,
            ...currentRequestOrigin(),
            ...(actor ? { actor } : {}),
        });
        await manager.save(event);
    }

    async getLogsForGroup(
        accessGroupUuid: string,
    ): Promise<[AccessGroupEventEntity[], number]> {
        return this.eventRepo.findAndCount({
            where: { accessGroup: { uuid: accessGroupUuid } },
            relations: {
                actor: true,
            },
            order: { createdAt: 'DESC' },
            skip: 0,
            take: MAX_ACCESS_GROUP_LOGS,
        });
    }
}
