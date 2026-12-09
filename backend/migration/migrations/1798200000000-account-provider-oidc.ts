import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Adds the provider `oidc`, the OpenID Connect provider configured with
 * `OIDC_ISSUER`.
 */
export class AccountProviderOidc1798200000000 implements MigrationInterface {
    name = 'AccountProviderOidc1798200000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TYPE "public"."account_provider_enum" ADD VALUE IF NOT EXISTS 'oidc'`,
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        // Postgres cannot remove a value from an enum; the type is rebuilt
        // without it. The users of OIDC accounts stay and can link another
        // provider with the same email.
        await queryRunner.query(
            `UPDATE "user" SET "account_uuid" = NULL WHERE "account_uuid" IN (SELECT "uuid" FROM "account" WHERE "provider" = 'oidc')`,
        );
        await queryRunner.query(
            `DELETE FROM "account" WHERE "provider" = 'oidc'`,
        );
        await queryRunner.query(
            `ALTER TABLE "account" DROP CONSTRAINT "provider_oauthID"`,
        );
        await queryRunner.query(
            `CREATE TYPE "public"."account_provider_enum_old" AS ENUM('google', 'github', 'fake-oauth')`,
        );
        await queryRunner.query(
            `ALTER TABLE "account" ALTER COLUMN "provider" TYPE "public"."account_provider_enum_old" USING "provider"::"text"::"public"."account_provider_enum_old"`,
        );
        await queryRunner.query(`DROP TYPE "public"."account_provider_enum"`);
        await queryRunner.query(
            `ALTER TYPE "public"."account_provider_enum_old" RENAME TO "account_provider_enum"`,
        );
        await queryRunner.query(
            `ALTER TABLE "account" ADD CONSTRAINT "provider_oauthID" UNIQUE ("provider", "oauthID")`,
        );
    }
}
