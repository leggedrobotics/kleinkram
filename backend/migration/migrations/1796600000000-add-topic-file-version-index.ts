import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Index on `topic."fileVersionUuid"`: loading the topics of a file version,
 * and every delete of a file version (`ON DELETE CASCADE`), scanned the whole
 * `topic` table without it (161k rows on production).
 *
 * `IF NOT EXISTS`: the index was created by hand (`CONCURRENTLY`) on
 * production on 2026-12-03, so there this migration changes nothing. Elsewhere
 * a plain `CREATE INDEX` blocks writes to `topic` while it is built.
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
