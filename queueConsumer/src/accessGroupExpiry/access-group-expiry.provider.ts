import { GroupMembershipEntity } from '@kleinkram/backend-common/entities/auth/group-membership.entity';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import { LessThan } from 'typeorm';
import logger from '../logger';

@Injectable()
export class AccessGroupExpiryProvider {
    constructor(
        @InjectRepository(GroupMembershipEntity)
        private groupMembershipRepository: Repository<GroupMembershipEntity>,
    ) {}

    /** Soft-deletes the group memberships whose expiration date passed. */
    async removeExpiredAccessGroups(): Promise<void> {
        const result = await this.groupMembershipRepository.softDelete({
            expirationDate: LessThan(new Date()),
        });

        const affectedRows = result.affected ?? 0;
        logger.debug(
            `Successfully soft-deleted ${String(affectedRows)} expired group memberships.`,
        );
    }
}
