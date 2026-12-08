import { ProjectAccessEntity } from '@kleinkram/backend-common';
import { AccessGroupRights } from '@kleinkram/shared';
import { FindOptionsWhere, IsNull, Not } from 'typeorm';

/**
 * A grant that keeps a project manageable: delete rights without an end date,
 * held by a group that is not soft-deleted (a stale affiliation group keeps its
 * grants, but no members). The join leaves soft-deleted groups out, so their
 * grants are the ones without a group.
 */
export const ownerGrant: FindOptionsWhere<ProjectAccessEntity> = {
    rights: AccessGroupRights.DELETE,
    expirationDate: IsNull(),
    accessGroup: { uuid: Not(IsNull()) },
};
