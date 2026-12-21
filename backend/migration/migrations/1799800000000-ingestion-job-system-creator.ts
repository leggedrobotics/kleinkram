import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Points ingestion jobs of the system user at its current UUID.
 *
 * Jobs created before UpdateSystemUserUuid1769000000000 can still carry the
 * old system user UUID: that migration ran with foreign key checks off and
 * does not touch `ingestion_job`. Postgres does not recheck the constraint, so
 * the database runs, but a restore of its dump fails on this foreign key.
 * The update only touches rows whose creator does not exist, so it does
 * nothing on databases without them.
 *
 * Down does nothing: these rows pointed at a user that no longer exists.
 */
export class IngestionJobSystemCreator1799800000000 implements MigrationInterface {
    name = 'IngestionJobSystemCreator1799800000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `UPDATE "ingestion_job" SET "creatorUuid" = '00000000-0000-4000-8000-000000000000'
             WHERE "creatorUuid" = '10000000-0000-0000-0000-000000000000'
               AND NOT EXISTS (SELECT 1 FROM "user" WHERE "uuid" = '10000000-0000-0000-0000-000000000000')
               AND EXISTS (SELECT 1 FROM "user" WHERE "uuid" = '00000000-0000-4000-8000-000000000000')`,
        );
    }

    public async down(): Promise<void> {
        // nothing to undo
    }
}
