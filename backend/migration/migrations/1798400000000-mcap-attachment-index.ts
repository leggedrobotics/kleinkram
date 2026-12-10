import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Adds the index of the attachments embedded in MCAP files, one row per
 * attachment of a file version, and the version columns the backfill selects
 * by.
 *
 * Cheap on a large instance: a new empty table, and two columns with constant
 * defaults, which Postgres adds without rewriting `file_version_entity`.
 */
export class McapAttachmentIndex1798400000000 implements MigrationInterface {
    name = 'McapAttachmentIndex1798400000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `CREATE TABLE "mcap_attachment" ("uuid" uuid NOT NULL DEFAULT uuid_generate_v4(), "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "deletedAt" TIMESTAMP WITH TIME ZONE, "fileVersionUuid" uuid NOT NULL, "ordinal" integer NOT NULL, "name" text NOT NULL, "mediaType" text NOT NULL DEFAULT '', "recordOffset" bigint NOT NULL, "recordLength" bigint NOT NULL, "dataOffset" bigint NOT NULL, "dataSize" bigint NOT NULL, "logTime" bigint, "createTime" bigint, CONSTRAINT "PK_060f042dbce2eb04b361eda2e1c" PRIMARY KEY ("uuid"))`,
        );
        await queryRunner.query(
            `CREATE INDEX "IDX_01f3713b7e10c75cbc11fcb967" ON "mcap_attachment"  ("deletedAt") `,
        );
        await queryRunner.query(
            `CREATE UNIQUE INDEX "IDX_77aeb4f83e890ef24e7d483901" ON "mcap_attachment"  ("fileVersionUuid", "ordinal") `,
        );
        await queryRunner.query(
            `ALTER TABLE "file_version_entity" ADD "attachmentIndexVersion" integer NOT NULL DEFAULT '0'`,
        );
        await queryRunner.query(
            `ALTER TABLE "file_version_entity" ADD "unindexedAttachmentCount" integer`,
        );
        await queryRunner.query(
            `ALTER TABLE "mcap_attachment" ADD CONSTRAINT "FK_9221ddc92b0d62479999b8eab02" FOREIGN KEY ("fileVersionUuid") REFERENCES "file_version_entity"("uuid") ON DELETE CASCADE ON UPDATE NO ACTION`,
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "mcap_attachment" DROP CONSTRAINT "FK_9221ddc92b0d62479999b8eab02"`,
        );
        await queryRunner.query(
            `ALTER TABLE "file_version_entity" DROP COLUMN "unindexedAttachmentCount"`,
        );
        await queryRunner.query(
            `ALTER TABLE "file_version_entity" DROP COLUMN "attachmentIndexVersion"`,
        );
        await queryRunner.query(
            `DROP INDEX "public"."IDX_77aeb4f83e890ef24e7d483901"`,
        );
        await queryRunner.query(
            `DROP INDEX "public"."IDX_01f3713b7e10c75cbc11fcb967"`,
        );
        await queryRunner.query(`DROP TABLE "mcap_attachment"`);
    }
}
