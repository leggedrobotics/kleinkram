import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Stores the client address of each session's sign-in or last refresh. A
 * nullable column without a default only changes the catalog.
 */
export class SessionLastUsedIp1798500000000 implements MigrationInterface {
    name = 'SessionLastUsedIp1798500000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "user_session" ADD "lastUsedIp" character varying(64)`,
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "user_session" DROP COLUMN "lastUsedIp"`,
        );
    }
}
