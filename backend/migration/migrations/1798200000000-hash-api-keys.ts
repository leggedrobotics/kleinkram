import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Replaces the plaintext `apikey` column with the SHA-256 digest of the key
 * and a display hint.
 *
 * Existing keys are UUIDs; their digest is computed from the lowercase text
 * form, which is what clients hold and what `apiKeyDigest` hashes, so keys of
 * actions that are running during the deploy keep working.
 */
export class HashApiKeys1798200000000 implements MigrationInterface {
    name = 'HashApiKeys1798200000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "apikey" ADD COLUMN IF NOT EXISTS "keyDigest" bytea`,
        );
        await queryRunner.query(
            `ALTER TABLE "apikey" ADD COLUMN IF NOT EXISTS "displayHint" character varying(16)`,
        );
        await queryRunner.query(
            `UPDATE "apikey"
             SET "keyDigest" = sha256(convert_to("apikey"::text, 'UTF8')),
                 "displayHint" = '…' || right("apikey"::text, 4)
             WHERE "keyDigest" IS NULL`,
        );
        await queryRunner.query(
            `ALTER TABLE "apikey" ALTER COLUMN "keyDigest" SET NOT NULL`,
        );
        await queryRunner.query(
            `ALTER TABLE "apikey" ALTER COLUMN "displayHint" SET NOT NULL`,
        );
        await queryRunner.query(
            `DROP INDEX IF EXISTS "public"."unique_apikey_active"`,
        );
        await queryRunner.query(
            `CREATE UNIQUE INDEX IF NOT EXISTS "unique_apikey_digest_active" ON "apikey" ("keyDigest") WHERE "deletedAt" IS NULL`,
        );
        await queryRunner.query(
            `ALTER TABLE "apikey" DROP COLUMN IF EXISTS "apikey"`,
        );
    }

    /**
     * The plaintext of the keys is gone, so every key gets a new random value
     * and the keys that are still live are revoked.
     */
    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "apikey" ADD "apikey" uuid NOT NULL DEFAULT uuid_generate_v4()`,
        );
        await queryRunner.query(
            `UPDATE "apikey" SET "deletedAt" = now() WHERE "deletedAt" IS NULL`,
        );
        await queryRunner.query(
            `DROP INDEX IF EXISTS "public"."unique_apikey_digest_active"`,
        );
        await queryRunner.query(
            `CREATE UNIQUE INDEX "unique_apikey_active" ON "apikey" ("apikey") WHERE "deletedAt" IS NULL`,
        );
        await queryRunner.query(
            `ALTER TABLE "apikey" DROP COLUMN "displayHint"`,
        );
        await queryRunner.query(`ALTER TABLE "apikey" DROP COLUMN "keyDigest"`);
    }
}
