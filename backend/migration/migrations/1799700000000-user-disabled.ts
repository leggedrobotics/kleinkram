import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Lets admins disable users. Adding nullable columns without a default only
 * changes the catalog; the foreign key is checked against a column that is
 * empty everywhere, so the migration takes no noticeable time.
 *
 * `down` drops the two event types again and fails while `system_event`
 * still holds events of either type.
 */
export class UserDisabled1799700000000 implements MigrationInterface {
    name = 'UserDisabled1799700000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "disabledAt" TIMESTAMP WITH TIME ZONE`,
        );
        await queryRunner.query(
            `ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "disabledByUuid" uuid`,
        );
        await queryRunner.query(
            `ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "disabledReason" character varying(500)`,
        );
        await queryRunner.query(
            `ALTER TYPE "public"."system_event_type_enum" ADD VALUE IF NOT EXISTS 'USER_DISABLED'`,
        );
        await queryRunner.query(
            `ALTER TYPE "public"."system_event_type_enum" ADD VALUE IF NOT EXISTS 'USER_ENABLED'`,
        );
        await queryRunner.query(
            `ALTER TABLE "user" DROP CONSTRAINT IF EXISTS "FK_ba177763bf6ff932296df53ed82"`,
        );
        await queryRunner.query(
            `ALTER TABLE "user" ADD CONSTRAINT "FK_ba177763bf6ff932296df53ed82" FOREIGN KEY ("disabledByUuid") REFERENCES "user"("uuid") ON DELETE SET NULL ON UPDATE NO ACTION`,
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "user" DROP CONSTRAINT "FK_ba177763bf6ff932296df53ed82"`,
        );
        await queryRunner.query(
            `CREATE TYPE "public"."system_event_type_enum_old" AS ENUM('SETTING_CHANGED', 'MAINTENANCE_STARTED', 'USER_EMAIL_CHANGED', 'API_KEY_CREATED', 'API_KEY_REGENERATED', 'API_KEY_REVOKED', 'API_KEY_RENAMED')`,
        );
        await queryRunner.query(
            `ALTER TABLE "system_event" ALTER COLUMN "type" TYPE "public"."system_event_type_enum_old" USING "type"::"text"::"public"."system_event_type_enum_old"`,
        );
        await queryRunner.query(`DROP TYPE "public"."system_event_type_enum"`);
        await queryRunner.query(
            `ALTER TYPE "public"."system_event_type_enum_old" RENAME TO "system_event_type_enum"`,
        );
        await queryRunner.query(
            `ALTER TABLE "user" DROP COLUMN "disabledReason"`,
        );
        await queryRunner.query(
            `ALTER TABLE "user" DROP COLUMN "disabledByUuid"`,
        );
        await queryRunner.query(`ALTER TABLE "user" DROP COLUMN "disabledAt"`);
    }
}
