import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Index on `topic."fileVersionUuid"`: loading the topics of a file version,
 * and every delete of a file version (`ON DELETE CASCADE`), scanned the whole
 * `topic` table without it (161k rows on production).
 *
 * A plain `CREATE INDEX` blocks writes to `topic` while it is built, about a
 * second on production.
 */
export class AddTopicFileVersionIndex1796600000000 implements MigrationInterface {
    name = 'AddTopicFileVersionIndex1796600000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `CREATE INDEX "IDX_f6e034f8bfd13df9df40da281d" ON "topic" ("fileVersionUuid") `,
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `DROP INDEX "public"."IDX_f6e034f8bfd13df9df40da281d"`,
        );
    }
}
