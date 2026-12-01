import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddCopySource1796130476567 implements MigrationInterface {
    name = 'AddCopySource1796130476567';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "file_entity" ADD "copySourceUuid" uuid`,
        );
        await queryRunner.query(
            `ALTER TABLE "file_entity" ADD "copyRequeues" integer NOT NULL DEFAULT '0'`,
        );
        await queryRunner.query(
            `CREATE INDEX "file_copy_source" ON "file_entity"  ("copySourceUuid") WHERE "copySourceUuid" IS NOT NULL`,
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP INDEX "public"."file_copy_source"`);
        await queryRunner.query(
            `ALTER TABLE "file_entity" DROP COLUMN "copyRequeues"`,
        );
        await queryRunner.query(
            `ALTER TABLE "file_entity" DROP COLUMN "copySourceUuid"`,
        );
    }
}
