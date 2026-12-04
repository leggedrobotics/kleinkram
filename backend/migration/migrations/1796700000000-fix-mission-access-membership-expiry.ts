import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * `mission_access_view_entity` skips memberships past their `expirationDate`,
 * as `project_access_view_entity` does. Expired memberships stay in
 * `group_membership` until the queue consumer's expiry job deletes them, so
 * the view has to filter them itself.
 *
 * Drops and recreates the view, so `up` ends in the same state whether the
 * view is unfixed, already fixed by hand, or missing. No data is copied. The
 * drop takes an ACCESS EXCLUSIVE lock on the view until the migration
 * transaction commits: it waits for running queries that read the view, and
 * permission checks wait behind it.
 */
export class FixMissionAccessMembershipExpiry1796700000000 implements MigrationInterface {
    name = 'FixMissionAccessMembershipExpiry1796700000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `DELETE FROM "typeorm_metadata" WHERE "type" = $1 AND "name" = $2 AND "schema" = $3`,
            ['VIEW', 'mission_access_view_entity', 'public'],
        );
        await queryRunner.query(
            `DROP VIEW IF EXISTS "mission_access_view_entity"`,
        );
        await queryRunner.query(`CREATE VIEW "mission_access_view_entity" AS 
        SELECT
            "mission"."uuid" AS "missionuuid",
            "user"."uuid" AS "useruuid",
            MAX("missionAccesses"."rights") AS "rights"
        FROM "mission" "mission"
        INNER JOIN "mission_access" "missionAccesses" ON "missionAccesses"."missionUuid" = "mission"."uuid"
        INNER JOIN "access_group" "accessGroup" ON "accessGroup"."uuid" = "missionAccesses"."accessGroupUuid"
        INNER JOIN "group_membership" "memberships" ON "memberships"."accessGroupUuid" = "accessGroup"."uuid" AND ("memberships"."expirationDate" IS NULL OR "memberships"."expirationDate" > NOW())
        INNER JOIN "user" "user" ON "user"."uuid" = "memberships"."userUuid"
        GROUP BY "mission"."uuid", "user"."uuid"
    `);
        await queryRunner.query(
            `INSERT INTO "typeorm_metadata"("database", "schema", "table", "type", "name", "value") VALUES (DEFAULT, $1, DEFAULT, $2, $3, $4)`,
            [
                'public',
                'VIEW',
                'mission_access_view_entity',
                'SELECT\n            "mission"."uuid" AS "missionuuid",\n            "user"."uuid" AS "useruuid",\n            MAX("missionAccesses"."rights") AS "rights"\n        FROM "mission" "mission"\n        INNER JOIN "mission_access" "missionAccesses" ON "missionAccesses"."missionUuid" = "mission"."uuid"\n        INNER JOIN "access_group" "accessGroup" ON "accessGroup"."uuid" = "missionAccesses"."accessGroupUuid"\n        INNER JOIN "group_membership" "memberships" ON "memberships"."accessGroupUuid" = "accessGroup"."uuid" AND ("memberships"."expirationDate" IS NULL OR "memberships"."expirationDate" > NOW())\n        INNER JOIN "user" "user" ON "user"."uuid" = "memberships"."userUuid"\n        GROUP BY "mission"."uuid", "user"."uuid"',
            ],
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `DELETE FROM "typeorm_metadata" WHERE "type" = $1 AND "name" = $2 AND "schema" = $3`,
            ['VIEW', 'mission_access_view_entity', 'public'],
        );
        await queryRunner.query(`DROP VIEW "mission_access_view_entity"`);
        await queryRunner.query(`CREATE VIEW "mission_access_view_entity" AS SELECT
            "mission"."uuid" AS "missionuuid",
            "user"."uuid" AS "useruuid",
            MAX("missionAccesses"."rights") AS "rights"
        FROM "mission" "mission"
        INNER JOIN "mission_access" "missionAccesses" ON "missionAccesses"."missionUuid" = "mission"."uuid"
        INNER JOIN "access_group" "accessGroup" ON "accessGroup"."uuid" = "missionAccesses"."accessGroupUuid"
        INNER JOIN "group_membership" "memberships" ON "memberships"."accessGroupUuid" = "accessGroup"."uuid"
        INNER JOIN "user" "user" ON "user"."uuid" = "memberships"."userUuid"
        GROUP BY "mission"."uuid", "user"."uuid"`);
        await queryRunner.query(
            `INSERT INTO "typeorm_metadata"("database", "schema", "table", "type", "name", "value") VALUES (DEFAULT, $1, DEFAULT, $2, $3, $4)`,
            [
                'public',
                'VIEW',
                'mission_access_view_entity',
                'SELECT\n            "mission"."uuid" AS "missionuuid",\n            "user"."uuid" AS "useruuid",\n            MAX("missionAccesses"."rights") AS "rights"\n        FROM "mission" "mission"\n        INNER JOIN "mission_access" "missionAccesses" ON "missionAccesses"."missionUuid" = "mission"."uuid"\n        INNER JOIN "access_group" "accessGroup" ON "accessGroup"."uuid" = "missionAccesses"."accessGroupUuid"\n        INNER JOIN "group_membership" "memberships" ON "memberships"."accessGroupUuid" = "accessGroup"."uuid"\n        INNER JOIN "user" "user" ON "user"."uuid" = "memberships"."userUuid"\n        GROUP BY "mission"."uuid", "user"."uuid"',
            ],
        );
    }
}
