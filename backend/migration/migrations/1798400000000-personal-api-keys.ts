import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Personal API keys: name, expiry, scope (`apikey_project`, `apikey_mission`)
 * and last use on `apikey`, the request log `apikey_request`, and the key on
 * `file_event`.
 *
 * Adding the nullable `file_event` column rewrites nothing; its index is built
 * while writes to `file_event` wait, which takes as long as a scan of that
 * table.
 */
export class PersonalApiKeys1798400000000 implements MigrationInterface {
    name = 'PersonalApiKeys1798400000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `CREATE TABLE "apikey_request" ("uuid" uuid NOT NULL DEFAULT uuid_generate_v4(), "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "method" character varying(10) NOT NULL, "url" text NOT NULL, "status" smallint NOT NULL, "ip" character varying(64), "apiKeyUuid" uuid NOT NULL, CONSTRAINT "PK_acaffbe90e5be11e6c2367c9eef" PRIMARY KEY ("uuid"))`,
        );
        await queryRunner.query(
            `CREATE INDEX "IDX_6186661f2bdf9cd92c34dad05a" ON "apikey_request"  ("createdAt") `,
        );
        await queryRunner.query(
            `CREATE INDEX "IDX_44eac5506efcda566f2fec2fe0" ON "apikey_request"  ("apiKeyUuid", "createdAt") `,
        );
        await queryRunner.query(
            `CREATE TABLE "apikey_project" ("apikeyUuid" uuid NOT NULL, "projectUuid" uuid NOT NULL, CONSTRAINT "PK_db7e05530c3b98fac3c0a163dad" PRIMARY KEY ("apikeyUuid", "projectUuid"))`,
        );
        await queryRunner.query(
            `CREATE INDEX "IDX_98b57ce6f70d3c7bef4a6f0ff8" ON "apikey_project"  ("apikeyUuid") `,
        );
        await queryRunner.query(
            `CREATE INDEX "IDX_953fcd00ecf2b6bc92c438fd30" ON "apikey_project"  ("projectUuid") `,
        );
        await queryRunner.query(
            `CREATE TABLE "apikey_mission" ("apikeyUuid" uuid NOT NULL, "missionUuid" uuid NOT NULL, CONSTRAINT "PK_96c82f1b3ac65ee991fd64e50e1" PRIMARY KEY ("apikeyUuid", "missionUuid"))`,
        );
        await queryRunner.query(
            `CREATE INDEX "IDX_80b50718aa245f81b520849d97" ON "apikey_mission"  ("apikeyUuid") `,
        );
        await queryRunner.query(
            `CREATE INDEX "IDX_82c9d78113735b46608fbf6327" ON "apikey_mission"  ("missionUuid") `,
        );
        await queryRunner.query(
            `ALTER TABLE "apikey" ADD "name" character varying(100)`,
        );
        await queryRunner.query(
            `ALTER TABLE "apikey" ADD "expiresAt" TIMESTAMP WITH TIME ZONE`,
        );
        await queryRunner.query(
            `ALTER TABLE "apikey" ADD "allProjects" boolean NOT NULL DEFAULT false`,
        );
        await queryRunner.query(
            `ALTER TABLE "apikey" ADD "lastUsedAt" TIMESTAMP WITH TIME ZONE`,
        );
        await queryRunner.query(
            `ALTER TABLE "apikey" ADD "lastUsedIp" character varying(64)`,
        );
        await queryRunner.query(
            `ALTER TABLE "apikey" ADD "lastUsedClient" character varying(32)`,
        );
        await queryRunner.query(
            `ALTER TABLE "file_event" ADD "apiKeyUuid" uuid`,
        );
        await queryRunner.query(
            `ALTER TYPE "public"."apikey_key_type_enum" ADD VALUE 'PERSONAL'`,
        );
        await queryRunner.query(
            `ALTER TYPE "public"."system_event_type_enum" ADD VALUE 'API_KEY_CREATED'`,
        );
        await queryRunner.query(
            `ALTER TYPE "public"."system_event_type_enum" ADD VALUE 'API_KEY_REGENERATED'`,
        );
        await queryRunner.query(
            `ALTER TYPE "public"."system_event_type_enum" ADD VALUE 'API_KEY_REVOKED'`,
        );
        await queryRunner.query(
            `CREATE INDEX "IDX_a003ab6025599802a063894c07" ON "file_event"  ("apiKeyUuid") `,
        );
        await queryRunner.query(
            `ALTER TABLE "apikey_request" ADD CONSTRAINT "FK_daadeb9dac80af098e87a9d4e2f" FOREIGN KEY ("apiKeyUuid") REFERENCES "apikey"("uuid") ON DELETE CASCADE ON UPDATE NO ACTION`,
        );
        await queryRunner.query(
            `ALTER TABLE "file_event" ADD CONSTRAINT "FK_a003ab6025599802a063894c07b" FOREIGN KEY ("apiKeyUuid") REFERENCES "apikey"("uuid") ON DELETE SET NULL ON UPDATE NO ACTION`,
        );
        await queryRunner.query(
            `ALTER TABLE "apikey_project" ADD CONSTRAINT "FK_98b57ce6f70d3c7bef4a6f0ff8d" FOREIGN KEY ("apikeyUuid") REFERENCES "apikey"("uuid") ON DELETE CASCADE ON UPDATE CASCADE`,
        );
        await queryRunner.query(
            `ALTER TABLE "apikey_project" ADD CONSTRAINT "FK_953fcd00ecf2b6bc92c438fd300" FOREIGN KEY ("projectUuid") REFERENCES "project"("uuid") ON DELETE CASCADE ON UPDATE CASCADE`,
        );
        await queryRunner.query(
            `ALTER TABLE "apikey_mission" ADD CONSTRAINT "FK_80b50718aa245f81b520849d979" FOREIGN KEY ("apikeyUuid") REFERENCES "apikey"("uuid") ON DELETE CASCADE ON UPDATE CASCADE`,
        );
        await queryRunner.query(
            `ALTER TABLE "apikey_mission" ADD CONSTRAINT "FK_82c9d78113735b46608fbf63277" FOREIGN KEY ("missionUuid") REFERENCES "mission"("uuid") ON DELETE CASCADE ON UPDATE CASCADE`,
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "apikey_mission" DROP CONSTRAINT "FK_82c9d78113735b46608fbf63277"`,
        );
        await queryRunner.query(
            `ALTER TABLE "apikey_mission" DROP CONSTRAINT "FK_80b50718aa245f81b520849d979"`,
        );
        await queryRunner.query(
            `ALTER TABLE "apikey_project" DROP CONSTRAINT "FK_953fcd00ecf2b6bc92c438fd300"`,
        );
        await queryRunner.query(
            `ALTER TABLE "apikey_project" DROP CONSTRAINT "FK_98b57ce6f70d3c7bef4a6f0ff8d"`,
        );
        await queryRunner.query(
            `ALTER TABLE "file_event" DROP CONSTRAINT "FK_a003ab6025599802a063894c07b"`,
        );
        await queryRunner.query(
            `ALTER TABLE "apikey_request" DROP CONSTRAINT "FK_daadeb9dac80af098e87a9d4e2f"`,
        );
        await queryRunner.query(
            `DROP INDEX "public"."IDX_a003ab6025599802a063894c07"`,
        );
        await queryRunner.query(
            `DELETE FROM "system_event" WHERE "type" IN ('API_KEY_CREATED', 'API_KEY_REGENERATED', 'API_KEY_REVOKED')`,
        );
        await queryRunner.query(
            `DELETE FROM "apikey" WHERE "key_type" = 'PERSONAL'`,
        );
        await queryRunner.query(
            `CREATE TYPE "public"."system_event_type_enum_old" AS ENUM('SETTING_CHANGED', 'MAINTENANCE_STARTED', 'USER_EMAIL_CHANGED')`,
        );
        await queryRunner.query(
            `ALTER TABLE "system_event" ALTER COLUMN "type" TYPE "public"."system_event_type_enum_old" USING "type"::"text"::"public"."system_event_type_enum_old"`,
        );
        await queryRunner.query(`DROP TYPE "public"."system_event_type_enum"`);
        await queryRunner.query(
            `ALTER TYPE "public"."system_event_type_enum_old" RENAME TO "system_event_type_enum"`,
        );
        await queryRunner.query(
            `CREATE TYPE "public"."apikey_key_type_enum_old" AS ENUM('ACTION')`,
        );
        await queryRunner.query(
            `ALTER TABLE "apikey" ALTER COLUMN "key_type" TYPE "public"."apikey_key_type_enum_old" USING "key_type"::"text"::"public"."apikey_key_type_enum_old"`,
        );
        await queryRunner.query(`DROP TYPE "public"."apikey_key_type_enum"`);
        await queryRunner.query(
            `ALTER TYPE "public"."apikey_key_type_enum_old" RENAME TO "apikey_key_type_enum"`,
        );
        await queryRunner.query(
            `ALTER TABLE "file_event" DROP COLUMN "apiKeyUuid"`,
        );
        await queryRunner.query(
            `ALTER TABLE "apikey" DROP COLUMN "lastUsedClient"`,
        );
        await queryRunner.query(
            `ALTER TABLE "apikey" DROP COLUMN "lastUsedIp"`,
        );
        await queryRunner.query(
            `ALTER TABLE "apikey" DROP COLUMN "lastUsedAt"`,
        );
        await queryRunner.query(
            `ALTER TABLE "apikey" DROP COLUMN "allProjects"`,
        );
        await queryRunner.query(`ALTER TABLE "apikey" DROP COLUMN "expiresAt"`);
        await queryRunner.query(`ALTER TABLE "apikey" DROP COLUMN "name"`);
        await queryRunner.query(
            `DROP INDEX "public"."IDX_82c9d78113735b46608fbf6327"`,
        );
        await queryRunner.query(
            `DROP INDEX "public"."IDX_80b50718aa245f81b520849d97"`,
        );
        await queryRunner.query(`DROP TABLE "apikey_mission"`);
        await queryRunner.query(
            `DROP INDEX "public"."IDX_953fcd00ecf2b6bc92c438fd30"`,
        );
        await queryRunner.query(
            `DROP INDEX "public"."IDX_98b57ce6f70d3c7bef4a6f0ff8"`,
        );
        await queryRunner.query(`DROP TABLE "apikey_project"`);
        await queryRunner.query(
            `DROP INDEX "public"."IDX_44eac5506efcda566f2fec2fe0"`,
        );
        await queryRunner.query(
            `DROP INDEX "public"."IDX_6186661f2bdf9cd92c34dad05a"`,
        );
        await queryRunner.query(`DROP TABLE "apikey_request"`);
    }
}
