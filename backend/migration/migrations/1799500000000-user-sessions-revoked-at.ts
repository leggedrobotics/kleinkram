import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Stores when an admin last signed a user out everywhere, so CLI logins
 * approved before stay denied even when the user had no session to end.
 *
 * Adding a nullable column without a default only changes the catalog: it
 * takes a brief exclusive lock on `user` and does not rewrite the table.
 */
export class UserSessionsRevokedAt1799500000000 implements MigrationInterface {
    name = 'UserSessionsRevokedAt1799500000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "sessionsRevokedAt" TIMESTAMP WITH TIME ZONE`,
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "user" DROP COLUMN "sessionsRevokedAt"`,
        );
    }
}
