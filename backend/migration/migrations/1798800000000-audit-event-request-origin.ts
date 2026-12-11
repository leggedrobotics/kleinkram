import { MigrationInterface, QueryRunner } from 'typeorm';

const TABLES = ['access_group_event', 'file_event', 'system_event'];

/**
 * Adds the client address and user agent of the request that caused an audit
 * event. Existing events keep null.
 *
 * Nullable columns without a default only touch the catalog: the statement
 * for each table takes a brief exclusive lock but rewrites no rows, so it
 * runs in milliseconds however large the audit tables are.
 */
export class AuditEventRequestOrigin1798800000000 implements MigrationInterface {
    name = 'AuditEventRequestOrigin1798800000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        for (const table of TABLES) {
            await queryRunner.query(
                `ALTER TABLE "${table}"
                    ADD COLUMN IF NOT EXISTS "ipAddress" character varying(64),
                    ADD COLUMN IF NOT EXISTS "userAgent" character varying(512)`,
            );
        }
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        for (const table of TABLES) {
            await queryRunner.query(
                `ALTER TABLE "${table}"
                    DROP COLUMN IF EXISTS "userAgent",
                    DROP COLUMN IF EXISTS "ipAddress"`,
            );
        }
    }
}
