import { AccessGroupRights } from '@kleinkram/shared';
import { ViewColumn, ViewEntity } from 'typeorm';

/**
 * The highest rights every user has on every mission granted directly to one
 * of their access groups. Rights through the mission's project are in
 * `ProjectAccessViewEntity`.
 *
 * Expired memberships stay in `group_membership` until the queue consumer's
 * expiry job deletes them, so the view has to skip them itself. Raw SQL gets
 * no soft-delete filter from TypeORM, so the view also skips soft-deleted
 * grants, groups and memberships.
 */
@ViewEntity({
    expression: `
        SELECT
            "mission"."uuid" AS "missionuuid",
            "user"."uuid" AS "useruuid",
            MAX("missionAccesses"."rights") AS "rights"
        FROM "mission" "mission"
        INNER JOIN "mission_access" "missionAccesses" ON "missionAccesses"."missionUuid" = "mission"."uuid" AND "missionAccesses"."deletedAt" IS NULL
        INNER JOIN "access_group" "accessGroup" ON "accessGroup"."uuid" = "missionAccesses"."accessGroupUuid" AND "accessGroup"."deletedAt" IS NULL
        INNER JOIN "group_membership" "memberships" ON "memberships"."accessGroupUuid" = "accessGroup"."uuid" AND "memberships"."deletedAt" IS NULL AND ("memberships"."expirationDate" IS NULL OR "memberships"."expirationDate" > NOW())
        INNER JOIN "user" "user" ON "user"."uuid" = "memberships"."userUuid"
        GROUP BY "mission"."uuid", "user"."uuid"
    `,
})
export class MissionAccessViewEntity {
    @ViewColumn({ name: 'missionuuid' })
    missionUuid!: string;

    @ViewColumn({ name: 'useruuid' })
    userUuid!: string;

    /** The highest level of access rights the user has for the mission. */
    @ViewColumn({
        name: 'rights',
        transformer: {
            from: (value: string) => Number.parseInt(value, 10),
            to: (value: number) => value,
        },
    })
    rights!: AccessGroupRights;
}
