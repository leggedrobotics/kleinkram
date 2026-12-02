import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Lets a project access entry end: `project_access.expirationDate`. The
 * permission view ignores entries whose date has passed. Existing entries
 * get no date and keep their access.
 */
export class AddProjectAccessExpiration1796212634293 implements MigrationInterface {
    name = 'AddProjectAccessExpiration1796212634293';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `DELETE FROM "typeorm_metadata" WHERE "type" = $1 AND "name" = $2 AND "schema" = $3`,
            ['VIEW', 'project_access_view_entity', 'public'],
        );
        await queryRunner.query(`DROP VIEW "project_access_view_entity"`);
        await queryRunner.query(
            `ALTER TABLE "project_access" ADD "expirationDate" TIMESTAMP`,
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
        GROUP BY "access"."projectuuid", "access"."useruuid"
    `);
        await queryRunner.query(
            `INSERT INTO "typeorm_metadata"("database", "schema", "table", "type", "name", "value") VALUES (DEFAULT, $1, DEFAULT, $2, $3, $4)`,
            [
                'public',
                'VIEW',
                'project_access_view_entity',
                'SELECT\n            "access"."projectuuid" AS "projectuuid",\n            "access"."useruuid" AS "useruuid",\n            MAX("access"."rights") AS "rights"\n        FROM (\n            SELECT\n                "projectAccesses"."projectUuid" AS "projectuuid",\n                "memberships"."userUuid" AS "useruuid",\n                "projectAccesses"."rights" AS "rights"\n            FROM "project_access" "projectAccesses"\n            INNER JOIN "access_group" "accessGroup" ON "accessGroup"."uuid" = "projectAccesses"."accessGroupUuid"\n            INNER JOIN "group_membership" "memberships" ON "memberships"."accessGroupUuid" = "accessGroup"."uuid" AND ("memberships"."expirationDate" IS NULL OR "memberships"."expirationDate" > NOW())\n            WHERE "projectAccesses"."expirationDate" IS NULL OR "projectAccesses"."expirationDate" > NOW()\n            UNION ALL\n            SELECT\n                "projectAccesses"."projectUuid" AS "projectuuid",\n                "user"."uuid" AS "useruuid",\n                \'0\'::"project_access_rights_enum" AS "rights"\n            FROM "project_access" "projectAccesses"\n            INNER JOIN "access_group" "accessGroup" ON "accessGroup"."uuid" = "projectAccesses"."accessGroupUuid" AND "accessGroup"."type" = \'PUBLIC\'\n            CROSS JOIN "user" "user"\n            WHERE "projectAccesses"."expirationDate" IS NULL OR "projectAccesses"."expirationDate" > NOW()\n        ) "access"\n        GROUP BY "access"."projectuuid", "access"."useruuid"',
            ],
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `DELETE FROM "typeorm_metadata" WHERE "type" = $1 AND "name" = $2 AND "schema" = $3`,
            ['VIEW', 'project_access_view_entity', 'public'],
        );
        await queryRunner.query(`DROP VIEW "project_access_view_entity"`);
        await queryRunner.query(
            `ALTER TABLE "project_access" DROP COLUMN "expirationDate"`,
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
            UNION ALL
            SELECT
                "projectAccesses"."projectUuid" AS "projectuuid",
                "user"."uuid" AS "useruuid",
                '0'::"project_access_rights_enum" AS "rights"
            FROM "project_access" "projectAccesses"
            INNER JOIN "access_group" "accessGroup" ON "accessGroup"."uuid" = "projectAccesses"."accessGroupUuid" AND "accessGroup"."type" = 'PUBLIC'
            CROSS JOIN "user" "user"
        ) "access"
        GROUP BY "access"."projectuuid", "access"."useruuid"`);
        await queryRunner.query(
            `INSERT INTO "typeorm_metadata"("database", "schema", "table", "type", "name", "value") VALUES (DEFAULT, $1, DEFAULT, $2, $3, $4)`,
            [
                'public',
                'VIEW',
                'project_access_view_entity',
                'SELECT\n            "access"."projectuuid" AS "projectuuid",\n            "access"."useruuid" AS "useruuid",\n            MAX("access"."rights") AS "rights"\n        FROM (\n            SELECT\n                "projectAccesses"."projectUuid" AS "projectuuid",\n                "memberships"."userUuid" AS "useruuid",\n                "projectAccesses"."rights" AS "rights"\n            FROM "project_access" "projectAccesses"\n            INNER JOIN "access_group" "accessGroup" ON "accessGroup"."uuid" = "projectAccesses"."accessGroupUuid"\n            INNER JOIN "group_membership" "memberships" ON "memberships"."accessGroupUuid" = "accessGroup"."uuid" AND ("memberships"."expirationDate" IS NULL OR "memberships"."expirationDate" > NOW())\n            UNION ALL\n            SELECT\n                "projectAccesses"."projectUuid" AS "projectuuid",\n                "user"."uuid" AS "useruuid",\n                \'0\'::"project_access_rights_enum" AS "rights"\n            FROM "project_access" "projectAccesses"\n            INNER JOIN "access_group" "accessGroup" ON "accessGroup"."uuid" = "projectAccesses"."accessGroupUuid" AND "accessGroup"."type" = \'PUBLIC\'\n            CROSS JOIN "user" "user"\n        ) "access"\n        GROUP BY "access"."projectuuid", "access"."useruuid"',
            ],
        );
    }
}
