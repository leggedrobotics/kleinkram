import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Records on every audit log event what the request authenticated with, and
 * the personal API key with its name. The new columns are nullable without a
 * default, so adding them only changes the catalog; events written before
 * stay without a credential. The indexes and foreign keys cover
 * `access_group_event` and `system_event`, which are small; `file_event`
 * already has both for `apiKeyUuid`.
 */
export class AuditCredential1798700000000 implements MigrationInterface {
    name = 'AuditCredential1798700000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `CREATE TYPE "public"."audit_credential_kind" AS ENUM('WEB_SESSION', 'CLI_SESSION', 'PERSONAL_API_KEY', 'ACTION_KEY', 'SYSTEM')`,
        );
        await queryRunner.query(
            `ALTER TABLE "access_group_event" ADD "credentialKind" "public"."audit_credential_kind"`,
        );
        await queryRunner.query(
            `ALTER TABLE "access_group_event" ADD "apiKeyUuid" uuid`,
        );
        await queryRunner.query(
            `ALTER TABLE "access_group_event" ADD "apiKeyName" character varying(100)`,
        );
        await queryRunner.query(
            `ALTER TABLE "file_event" ADD "credentialKind" "public"."audit_credential_kind"`,
        );
        await queryRunner.query(
            `ALTER TABLE "file_event" ADD "apiKeyName" character varying(100)`,
        );
        await queryRunner.query(
            `ALTER TABLE "system_event" ADD "credentialKind" "public"."audit_credential_kind"`,
        );
        await queryRunner.query(
            `ALTER TABLE "system_event" ADD "apiKeyUuid" uuid`,
        );
        await queryRunner.query(
            `ALTER TABLE "system_event" ADD "apiKeyName" character varying(100)`,
        );
        await queryRunner.query(
            `ALTER TYPE "public"."system_event_type_enum" ADD VALUE 'API_KEY_RENAMED'`,
        );
        await queryRunner.query(
            `CREATE INDEX "IDX_a57902db3224f905173e47b740" ON "access_group_event" ("apiKeyUuid") `,
        );
        await queryRunner.query(
            `CREATE INDEX "IDX_4244f42ec7e31352b155e954b9" ON "system_event" ("apiKeyUuid") `,
        );
        await queryRunner.query(
            `ALTER TABLE "access_group_event" ADD CONSTRAINT "FK_a57902db3224f905173e47b7402" FOREIGN KEY ("apiKeyUuid") REFERENCES "apikey"("uuid") ON DELETE SET NULL ON UPDATE NO ACTION`,
        );
        await queryRunner.query(
            `ALTER TABLE "system_event" ADD CONSTRAINT "FK_4244f42ec7e31352b155e954b98" FOREIGN KEY ("apiKeyUuid") REFERENCES "apikey"("uuid") ON DELETE SET NULL ON UPDATE NO ACTION`,
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "system_event" DROP CONSTRAINT "FK_4244f42ec7e31352b155e954b98"`,
        );
        await queryRunner.query(
            `ALTER TABLE "access_group_event" DROP CONSTRAINT "FK_a57902db3224f905173e47b7402"`,
        );
        await queryRunner.query(
            `DROP INDEX "public"."IDX_4244f42ec7e31352b155e954b9"`,
        );
        await queryRunner.query(
            `DROP INDEX "public"."IDX_a57902db3224f905173e47b740"`,
        );
        await queryRunner.query(
            `DELETE FROM "system_event" WHERE "type" = 'API_KEY_RENAMED'`,
        );
        await queryRunner.query(
            `CREATE TYPE "public"."system_event_type_enum_old" AS ENUM('SETTING_CHANGED', 'MAINTENANCE_STARTED', 'USER_EMAIL_CHANGED', 'API_KEY_CREATED', 'API_KEY_REGENERATED', 'API_KEY_REVOKED')`,
        );
        await queryRunner.query(
            `ALTER TABLE "system_event" ALTER COLUMN "type" TYPE "public"."system_event_type_enum_old" USING "type"::"text"::"public"."system_event_type_enum_old"`,
        );
        await queryRunner.query(`DROP TYPE "public"."system_event_type_enum"`);
        await queryRunner.query(
            `ALTER TYPE "public"."system_event_type_enum_old" RENAME TO "system_event_type_enum"`,
        );
        await queryRunner.query(
            `ALTER TABLE "system_event" DROP COLUMN "apiKeyName"`,
        );
        await queryRunner.query(
            `ALTER TABLE "system_event" DROP COLUMN "apiKeyUuid"`,
        );
        await queryRunner.query(
            `ALTER TABLE "system_event" DROP COLUMN "credentialKind"`,
        );
        await queryRunner.query(
            `ALTER TABLE "file_event" DROP COLUMN "apiKeyName"`,
        );
        await queryRunner.query(
            `ALTER TABLE "file_event" DROP COLUMN "credentialKind"`,
        );
        await queryRunner.query(
            `ALTER TABLE "access_group_event" DROP COLUMN "apiKeyName"`,
        );
        await queryRunner.query(
            `ALTER TABLE "access_group_event" DROP COLUMN "apiKeyUuid"`,
        );
        await queryRunner.query(
            `ALTER TABLE "access_group_event" DROP COLUMN "credentialKind"`,
        );
        await queryRunner.query(`DROP TYPE "public"."audit_credential_kind"`);
    }
}
