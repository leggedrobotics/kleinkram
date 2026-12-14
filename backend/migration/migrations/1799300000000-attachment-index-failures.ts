import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Counts failed reads of the attachment index backfill per file version.
 *
 * A column with a constant default is added to the catalog only, without
 * rewriting `file_version_entity`.
 */
export class AttachmentIndexFailures1799300000000 implements MigrationInterface {
    name = 'AttachmentIndexFailures1799300000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "file_version_entity" ADD "attachmentIndexFailures" smallint NOT NULL DEFAULT '0'`,
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "file_version_entity" DROP COLUMN "attachmentIndexFailures"`,
        );
    }
}
