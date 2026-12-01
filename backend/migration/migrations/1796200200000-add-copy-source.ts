import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddCopySource1796200200000 implements MigrationInterface {
    name = 'AddCopySource1796200200000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "file_version_entity" ADD "copySourceVersionUuid" uuid`,
        );
        await queryRunner.query(
            `ALTER TABLE "file_version_entity" ADD "copyRequeues" integer NOT NULL DEFAULT '0'`,
        );
        await queryRunner.query(
            `CREATE INDEX "file_version_copy_source" ON "file_version_entity"  ("copySourceVersionUuid") WHERE "copySourceVersionUuid" IS NOT NULL`,
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `DROP INDEX "public"."file_version_copy_source"`,
        );
        await queryRunner.query(
            `ALTER TABLE "file_version_entity" DROP COLUMN "copyRequeues"`,
        );
        await queryRunner.query(
            `ALTER TABLE "file_version_entity" DROP COLUMN "copySourceVersionUuid"`,
        );
    }
}
