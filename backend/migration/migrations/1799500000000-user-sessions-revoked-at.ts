import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Stores when an admin last signed a user out everywhere, so CLI logins
 * approved before stay denied even when the user had no session to end.
 *
 * The backfill takes the time from the sessions an admin ended, which is
 * what the API checked before this column existed: a CLI login approved
 * shortly before the upgrade and collected after it stays denied.
 *
 * Adding a nullable column without a default only changes the catalog. The
 * backfill reads `user_session` once and updates one row per user an admin
 * ever signed out; both take seconds even on a large instance.
 */
export class UserSessionsRevokedAt1799500000000 implements MigrationInterface {
    name = 'UserSessionsRevokedAt1799500000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "sessionsRevokedAt" TIMESTAMP WITH TIME ZONE`,
        );
        await queryRunner.query(
            `UPDATE "user" SET "sessionsRevokedAt" = revoked.at
             FROM (
                 SELECT "userUuid", MAX("revokedAt") AS at
                 FROM "user_session"
                 WHERE "revokedReason" = 'admin'
                 GROUP BY "userUuid"
             ) AS revoked
             WHERE "user".uuid = revoked."userUuid"
               AND ("user"."sessionsRevokedAt" IS NULL
                    OR "user"."sessionsRevokedAt" < revoked.at)`,
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "user" DROP COLUMN "sessionsRevokedAt"`,
        );
    }
}
