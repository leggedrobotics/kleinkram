import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * `project_access_view_entity` and `mission_access_view_entity` skip
 * soft-deleted grants, access groups and group memberships. Raw SQL gets no
 * soft-delete filter from TypeORM, so the views counted them: a soft-deleted
 * membership kept its rights, and a soft-deleted grant kept its rights next to
 * a lower grant added later, through `MAX(rights)`.
 *
 * Drops and recreates both views, so `up` ends in the same state whatever
 * version of them an instance has. No data is copied. The drop takes an
 * ACCESS EXCLUSIVE lock on each view until the migration transaction commits:
 * it waits for running queries that read the views, and permission checks
 * wait behind it.
 */
export class AccessViewsIgnoreSoftDeleted1797100000000 implements MigrationInterface {
    name = 'AccessViewsIgnoreSoftDeleted1797100000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `DELETE FROM "typeorm_metadata" WHERE "type" = $1 AND "name" = $2 AND "schema" = $3`,
            ['VIEW', 'mission_access_view_entity', 'public'],
        );
        await queryRunner.query(
            `DROP VIEW IF EXISTS "mission_access_view_entity"`,
        );
        await queryRunner.query(
            `DELETE FROM "typeorm_metadata" WHERE "type" = $1 AND "name" = $2 AND "schema" = $3`,
            ['VIEW', 'project_access_view_entity', 'public'],
        );
        await queryRunner.query(
            `DROP VIEW IF EXISTS "project_access_view_entity"`,
        );
        await queryRunner.query(`CREATE VIEW "mission_access_view_entity" AS 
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
    `);
        await queryRunner.query(
            `INSERT INTO "typeorm_metadata"("database", "schema", "table", "type", "name", "value") VALUES (DEFAULT, $1, DEFAULT, $2, $3, $4)`,
            [
                'public',
                'VIEW',
                'mission_access_view_entity',
                'SELECT\n            "mission"."uuid" AS "missionuuid",\n            "user"."uuid" AS "useruuid",\n            MAX("missionAccesses"."rights") AS "rights"\n        FROM "mission" "mission"\n        INNER JOIN "mission_access" "missionAccesses" ON "missionAccesses"."missionUuid" = "mission"."uuid" AND "missionAccesses"."deletedAt" IS NULL\n        INNER JOIN "access_group" "accessGroup" ON "accessGroup"."uuid" = "missionAccesses"."accessGroupUuid" AND "accessGroup"."deletedAt" IS NULL\n        INNER JOIN "group_membership" "memberships" ON "memberships"."accessGroupUuid" = "accessGroup"."uuid" AND "memberships"."deletedAt" IS NULL AND ("memberships"."expirationDate" IS NULL OR "memberships"."expirationDate" > NOW())\n        INNER JOIN "user" "user" ON "user"."uuid" = "memberships"."userUuid"\n        GROUP BY "mission"."uuid", "user"."uuid"',
            ],
        );
        await queryRunner.query(`CREATE VIEW "project_access_view_entity" AS 
        SELECT
            "access"."projectuuid" AS "projectuuid",
            "access"."useruuid" AS "useruuid",
            MAX("access"."rights") AS "rights"
        FROM (
            SELECT
                "projectAccesses"."projectUuid" AS "projectuuid",
                "memberships"."userUuid" AS "useruuid",
                "projectAccesses"."rights" AS "rights"
            FROM "project_access" "projectAccesses"
            INNER JOIN "access_group" "accessGroup" ON "accessGroup"."uuid" = "projectAccesses"."accessGroupUuid" AND "accessGroup"."deletedAt" IS NULL
            INNER JOIN "group_membership" "memberships" ON "memberships"."accessGroupUuid" = "accessGroup"."uuid" AND "memberships"."deletedAt" IS NULL AND ("memberships"."expirationDate" IS NULL OR "memberships"."expirationDate" > NOW())
            WHERE "projectAccesses"."deletedAt" IS NULL AND ("projectAccesses"."expirationDate" IS NULL OR "projectAccesses"."expirationDate" > NOW())
            UNION ALL
            SELECT
                "projectAccesses"."projectUuid" AS "projectuuid",
                "user"."uuid" AS "useruuid",
                '0'::"project_access_rights_enum" AS "rights"
            FROM "project_access" "projectAccesses"
            INNER JOIN "access_group" "accessGroup" ON "accessGroup"."uuid" = "projectAccesses"."accessGroupUuid" AND "accessGroup"."type" = 'PUBLIC' AND "accessGroup"."deletedAt" IS NULL
            CROSS JOIN "user" "user"
            WHERE "projectAccesses"."deletedAt" IS NULL AND ("projectAccesses"."expirationDate" IS NULL OR "projectAccesses"."expirationDate" > NOW())
        ) "access"
        GROUP BY "access"."projectuuid", "access"."useruuid"
    `);
        await queryRunner.query(
            `INSERT INTO "typeorm_metadata"("database", "schema", "table", "type", "name", "value") VALUES (DEFAULT, $1, DEFAULT, $2, $3, $4)`,
            [
                'public',
                'VIEW',
                'project_access_view_entity',
                'SELECT\n            "access"."projectuuid" AS "projectuuid",\n            "access"."useruuid" AS "useruuid",\n            MAX("access"."rights") AS "rights"\n        FROM (\n            SELECT\n                "projectAccesses"."projectUuid" AS "projectuuid",\n                "memberships"."userUuid" AS "useruuid",\n                "projectAccesses"."rights" AS "rights"\n            FROM "project_access" "projectAccesses"\n            INNER JOIN "access_group" "accessGroup" ON "accessGroup"."uuid" = "projectAccesses"."accessGroupUuid" AND "accessGroup"."deletedAt" IS NULL\n            INNER JOIN "group_membership" "memberships" ON "memberships"."accessGroupUuid" = "accessGroup"."uuid" AND "memberships"."deletedAt" IS NULL AND ("memberships"."expirationDate" IS NULL OR "memberships"."expirationDate" > NOW())\n            WHERE "projectAccesses"."deletedAt" IS NULL AND ("projectAccesses"."expirationDate" IS NULL OR "projectAccesses"."expirationDate" > NOW())\n            UNION ALL\n            SELECT\n                "projectAccesses"."projectUuid" AS "projectuuid",\n                "user"."uuid" AS "useruuid",\n                \'0\'::"project_access_rights_enum" AS "rights"\n            FROM "project_access" "projectAccesses"\n            INNER JOIN "access_group" "accessGroup" ON "accessGroup"."uuid" = "projectAccesses"."accessGroupUuid" AND "accessGroup"."type" = \'PUBLIC\' AND "accessGroup"."deletedAt" IS NULL\n            CROSS JOIN "user" "user"\n            WHERE "projectAccesses"."deletedAt" IS NULL AND ("projectAccesses"."expirationDate" IS NULL OR "projectAccesses"."expirationDate" > NOW())\n        ) "access"\n        GROUP BY "access"."projectuuid", "access"."useruuid"',
            ],
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `DELETE FROM "typeorm_metadata" WHERE "type" = $1 AND "name" = $2 AND "schema" = $3`,
            ['VIEW', 'project_access_view_entity', 'public'],
        );
        await queryRunner.query(
            `DROP VIEW IF EXISTS "project_access_view_entity"`,
        );
        await queryRunner.query(
            `DELETE FROM "typeorm_metadata" WHERE "type" = $1 AND "name" = $2 AND "schema" = $3`,
            ['VIEW', 'mission_access_view_entity', 'public'],
        );
        await queryRunner.query(
            `DROP VIEW IF EXISTS "mission_access_view_entity"`,
        );
        await queryRunner.query(`CREATE VIEW "project_access_view_entity" AS SELECT
            "access"."projectuuid" AS "projectuuid",
            "access"."useruuid" AS "useruuid",
            MAX("access"."rights") AS "rights"
        FROM (
            SELECT
                "projectAccesses"."projectUuid" AS "projectuuid",
                "memberships"."userUuid" AS "useruuid",
                "projectAccesses"."rights" AS "rights"
            FROM "project_access" "projectAccesses"
            INNER JOIN "access_group" "accessGroup" ON "accessGroup"."uuid" = "projectAccesses"."accessGroupUuid"
            INNER JOIN "group_membership" "memberships" ON "memberships"."accessGroupUuid" = "accessGroup"."uuid" AND ("memberships"."expirationDate" IS NULL OR "memberships"."expirationDate" > NOW())
            WHERE "projectAccesses"."expirationDate" IS NULL OR "projectAccesses"."expirationDate" > NOW()
            UNION ALL
            SELECT
                "projectAccesses"."projectUuid" AS "projectuuid",
                "user"."uuid" AS "useruuid",
                '0'::"project_access_rights_enum" AS "rights"
            FROM "project_access" "projectAccesses"
            INNER JOIN "access_group" "accessGroup" ON "accessGroup"."uuid" = "projectAccesses"."accessGroupUuid" AND "accessGroup"."type" = 'PUBLIC'
            CROSS JOIN "user" "user"
            WHERE "projectAccesses"."expirationDate" IS NULL OR "projectAccesses"."expirationDate" > NOW()
        ) "access"
        GROUP BY "access"."projectuuid", "access"."useruuid"`);
        await queryRunner.query(
            `INSERT INTO "typeorm_metadata"("database", "schema", "table", "type", "name", "value") VALUES (DEFAULT, $1, DEFAULT, $2, $3, $4)`,
            [
                'public',
                'VIEW',
                'project_access_view_entity',
                'SELECT\n            "access"."projectuuid" AS "projectuuid",\n            "access"."useruuid" AS "useruuid",\n            MAX("access"."rights") AS "rights"\n        FROM (\n            SELECT\n                "projectAccesses"."projectUuid" AS "projectuuid",\n                "memberships"."userUuid" AS "useruuid",\n                "projectAccesses"."rights" AS "rights"\n            FROM "project_access" "projectAccesses"\n            INNER JOIN "access_group" "accessGroup" ON "accessGroup"."uuid" = "projectAccesses"."accessGroupUuid"\n            INNER JOIN "group_membership" "memberships" ON "memberships"."accessGroupUuid" = "accessGroup"."uuid" AND ("memberships"."expirationDate" IS NULL OR "memberships"."expirationDate" > NOW())\n            WHERE "projectAccesses"."expirationDate" IS NULL OR "projectAccesses"."expirationDate" > NOW()\n            UNION ALL\n            SELECT\n                "projectAccesses"."projectUuid" AS "projectuuid",\n                "user"."uuid" AS "useruuid",\n                \'0\'::"project_access_rights_enum" AS "rights"\n            FROM "project_access" "projectAccesses"\n            INNER JOIN "access_group" "accessGroup" ON "accessGroup"."uuid" = "projectAccesses"."accessGroupUuid" AND "accessGroup"."type" = \'PUBLIC\'\n            CROSS JOIN "user" "user"\n            WHERE "projectAccesses"."expirationDate" IS NULL OR "projectAccesses"."expirationDate" > NOW()\n        ) "access"\n        GROUP BY "access"."projectuuid", "access"."useruuid"',
            ],
        );
        await queryRunner.query(`CREATE VIEW "mission_access_view_entity" AS SELECT
            "mission"."uuid" AS "missionuuid",
            "user"."uuid" AS "useruuid",
            MAX("missionAccesses"."rights") AS "rights"
        FROM "mission" "mission"
        INNER JOIN "mission_access" "missionAccesses" ON "missionAccesses"."missionUuid" = "mission"."uuid"
        INNER JOIN "access_group" "accessGroup" ON "accessGroup"."uuid" = "missionAccesses"."accessGroupUuid"
        INNER JOIN "group_membership" "memberships" ON "memberships"."accessGroupUuid" = "accessGroup"."uuid" AND ("memberships"."expirationDate" IS NULL OR "memberships"."expirationDate" > NOW())
        INNER JOIN "user" "user" ON "user"."uuid" = "memberships"."userUuid"
        GROUP BY "mission"."uuid", "user"."uuid"`);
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
}
