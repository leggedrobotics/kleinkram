import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Restores the index on `file_entity."missionUuid"`.
 *
 * `1766151003272-add-indexes` created it, but `1767946605375-recreate-indexes`
 * dropped it again: it was generated from entities without an `@Index` for
 * it, so its `up` drops the index instead of adding it back. Without it, every
 * file count and size of the mission list scans all of `file_entity`.
 *
 * Every Kleinkram instance that ran `1767946605375` lacks the index and gets it
 * from this migration. `IF NOT EXISTS` only because it was created by hand on
 * the RSL instance (datasets.leggedrobotics.com) on 2026-12-03, where this
 * migration therefore changes nothing.
 */
export class AddFileMissionIndex1796500000000 implements MigrationInterface {
    name = 'AddFileMissionIndex1796500000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `CREATE INDEX IF NOT EXISTS "IDX_cff24fb6f37558b50778134d28" ON "file_entity" ("missionUuid") `,
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `DROP INDEX "public"."IDX_cff24fb6f37558b50778134d28"`,
        );
    }
}
