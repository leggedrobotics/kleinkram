import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Adds the audit log event an admin writes when changing the email of a user.
 *
 * Adding an enum value only touches the catalog: it takes no table lock and
 * runs instantly on any instance size.
 */
export class UserEmailChangedEvent1798100000000 implements MigrationInterface {
    name = 'UserEmailChangedEvent1798100000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TYPE "public"."system_event_type_enum" ADD VALUE IF NOT EXISTS 'USER_EMAIL_CHANGED'`,
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `DELETE FROM "system_event" WHERE "type" = 'USER_EMAIL_CHANGED'`,
        );
        await queryRunner.query(
            `CREATE TYPE "public"."system_event_type_enum_old" AS ENUM('SETTING_CHANGED', 'MAINTENANCE_STARTED')`,
        );
        await queryRunner.query(
            `ALTER TABLE "system_event" ALTER COLUMN "type" TYPE "public"."system_event_type_enum_old" USING "type"::"text"::"public"."system_event_type_enum_old"`,
        );
        await queryRunner.query(`DROP TYPE "public"."system_event_type_enum"`);
        await queryRunner.query(
            `ALTER TYPE "public"."system_event_type_enum_old" RENAME TO "system_event_type_enum"`,
        );
    }
}
