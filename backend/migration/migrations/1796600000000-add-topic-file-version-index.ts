import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Index on `topic."fileVersionUuid"`: loading the topics of a file version,
 * and every delete of a file version (`ON DELETE CASCADE`), scanned the whole
 * `topic` table without it (161k rows on the RSL instance).
 *
 * Every Kleinkram instance gets the index from this migration. `IF NOT EXISTS`
 * only because it was created by hand (`CONCURRENTLY`) on the RSL instance
 * (datasets.leggedrobotics.com) on 2026-12-03, where this migration therefore
 * changes nothing. Elsewhere the plain `CREATE INDEX` blocks writes to `topic`
 * while it builds (2 s for 161k topics on the RSL instance).
 */
export class AddTopicFileVersionIndex1796600000000 implements MigrationInterface {
    name = 'AddTopicFileVersionIndex1796600000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `CREATE INDEX IF NOT EXISTS "IDX_f6e034f8bfd13df9df40da281d" ON "topic" ("fileVersionUuid") `,
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `DROP INDEX "public"."IDX_f6e034f8bfd13df9df40da281d"`,
        );
    }
}
