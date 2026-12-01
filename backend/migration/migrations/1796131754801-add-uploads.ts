import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddUploads1796131754801 implements MigrationInterface {
    name = 'AddUploads1796131754801';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `CREATE TABLE "upload" ("uuid" uuid NOT NULL DEFAULT uuid_generate_v4(), "createdAt" TIMESTAMP NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP NOT NULL DEFAULT now(), "deletedAt" TIMESTAMP, "sealStartedAt" TIMESTAMP, "sealedAt" TIMESTAMP, "fileUuid" uuid, CONSTRAINT "PK_8c4478cf0c29280ac23906112c7" PRIMARY KEY ("uuid"))`,
        );
        await queryRunner.query(
            `CREATE INDEX "IDX_050514bdb613ba7bda993e30d5" ON "upload"  ("deletedAt") `,
        );
        await queryRunner.query(
            `CREATE INDEX "IDX_2bcf282283fe1521b2e7186ed6" ON "upload"  ("fileUuid", "createdAt") `,
        );
        await queryRunner.query(
            `ALTER TABLE "upload" ADD CONSTRAINT "FK_18f71014c3620cffb97e41917af" FOREIGN KEY ("fileUuid") REFERENCES "file_entity"("uuid") ON DELETE SET NULL ON UPDATE NO ACTION`,
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "upload" DROP CONSTRAINT "FK_18f71014c3620cffb97e41917af"`,
        );
        await queryRunner.query(
            `DROP INDEX "public"."IDX_2bcf282283fe1521b2e7186ed6"`,
        );
        await queryRunner.query(
            `DROP INDEX "public"."IDX_050514bdb613ba7bda993e30d5"`,
        );
        await queryRunner.query(`DROP TABLE "upload"`);
    }
}
