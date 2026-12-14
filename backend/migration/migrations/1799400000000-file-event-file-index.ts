import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Indexes `file_event` by file and time: the audit log of a file and the
 * lookup of a repeated download link use both filter on the file.
 *
 * The plain CREATE INDEX blocks writes to `file_event` while it builds; on a
 * table with millions of rows that takes seconds, not minutes. IF NOT EXISTS
 * keeps the migration working where the index was created by hand.
 */
export class FileEventFileIndex1799400000000 implements MigrationInterface {
    name = 'FileEventFileIndex1799400000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `CREATE INDEX IF NOT EXISTS "IDX_e89e309922a276c5ab37590ef5" ON "file_event" ("fileUuid", "createdAt")`,
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `DROP INDEX "public"."IDX_e89e309922a276c5ab37590ef5"`,
        );
    }
}
