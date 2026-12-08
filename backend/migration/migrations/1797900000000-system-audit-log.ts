import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Adds `system_event` for admin changes (settings, maintenance jobs) and
 * `createdAt` indexes so the instance-wide audit log can read each event
 * table newest first.
 *
 * The plain CREATE INDEX blocks writes to `file_event` while it builds; on a
 * table with millions of rows that takes seconds, not minutes.
 */
export class SystemAuditLog1797900000000 implements MigrationInterface {
    name = 'SystemAuditLog1797900000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `CREATE TYPE "public"."system_event_type_enum" AS ENUM('SETTING_CHANGED', 'MAINTENANCE_STARTED')`,
        );
        await queryRunner.query(
            `CREATE TABLE "system_event" ("uuid" uuid NOT NULL DEFAULT uuid_generate_v4(), "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "type" "public"."system_event_type_enum" NOT NULL, "details" jsonb NOT NULL DEFAULT '{}', "actorUuid" uuid, CONSTRAINT "PK_28803eaf8866a9dbf0d72fdff96" PRIMARY KEY ("uuid"))`,
        );
        await queryRunner.query(
            `CREATE INDEX "IDX_601c0d71f23b001d1e0d7c8424" ON "system_event" ("createdAt")`,
        );
        await queryRunner.query(
            `CREATE INDEX IF NOT EXISTS "IDX_30d022248cf7970934bc60f559" ON "access_group_event" ("createdAt")`,
        );
        await queryRunner.query(
            `CREATE INDEX IF NOT EXISTS "IDX_ad125282dc65e7b1fd4005c016" ON "file_event" ("createdAt")`,
        );
        await queryRunner.query(
            `ALTER TABLE "system_event" ADD CONSTRAINT "FK_c5e48acd0e58bc8fe52e49279dc" FOREIGN KEY ("actorUuid") REFERENCES "user"("uuid") ON DELETE SET NULL ON UPDATE NO ACTION`,
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "system_event" DROP CONSTRAINT "FK_c5e48acd0e58bc8fe52e49279dc"`,
        );
        await queryRunner.query(
            `DROP INDEX "public"."IDX_ad125282dc65e7b1fd4005c016"`,
        );
        await queryRunner.query(
            `DROP INDEX "public"."IDX_30d022248cf7970934bc60f559"`,
        );
        await queryRunner.query(
            `DROP INDEX "public"."IDX_601c0d71f23b001d1e0d7c8424"`,
        );
        await queryRunner.query(`DROP TABLE "system_event"`);
        await queryRunner.query(`DROP TYPE "public"."system_event_type_enum"`);
    }
}
