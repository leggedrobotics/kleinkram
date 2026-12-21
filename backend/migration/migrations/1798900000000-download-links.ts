import { MigrationInterface, QueryRunner } from 'typeorm';

export class DownloadLinks1798900000000 implements MigrationInterface {
    name = 'DownloadLinks1798900000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `CREATE TABLE "download_link" ("uuid" uuid NOT NULL DEFAULT uuid_generate_v4(), "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "deletedAt" TIMESTAMP WITH TIME ZONE, "fileUuid" uuid NOT NULL, "versionUuid" uuid NOT NULL, "createdByUuid" uuid, "expiresAt" TIMESTAMP WITH TIME ZONE NOT NULL, CONSTRAINT "PK_2fa8ee21f3032c03c41ee0befa4" PRIMARY KEY ("uuid"))`,
        );
        await queryRunner.query(
            `CREATE INDEX "IDX_71fc85f83c65884b33f13cf003" ON "download_link" ("deletedAt") `,
        );
        await queryRunner.query(
            `CREATE INDEX "IDX_56c1947b97c43bd232793d68fd" ON "download_link" ("fileUuid", "createdAt") `,
        );
        // Not used in this transaction, so `ADD VALUE` is enough here.
        await queryRunner.query(
            `ALTER TYPE "public"."file_event_type_enum" ADD VALUE IF NOT EXISTS 'DOWNLOAD_LINK_CREATED'`,
        );
        await queryRunner.query(
            `ALTER TYPE "public"."file_event_type_enum" ADD VALUE IF NOT EXISTS 'DOWNLOAD_LINK_USED'`,
        );
        await queryRunner.query(
            `ALTER TABLE "download_link" ADD CONSTRAINT "FK_318f0b359b0290c32e892f4336e" FOREIGN KEY ("fileUuid") REFERENCES "file_entity"("uuid") ON DELETE CASCADE ON UPDATE NO ACTION`,
        );
        await queryRunner.query(
            `ALTER TABLE "download_link" ADD CONSTRAINT "FK_f0ddbcc5df28195590ed1e33008" FOREIGN KEY ("versionUuid") REFERENCES "file_version_entity"("uuid") ON DELETE CASCADE ON UPDATE NO ACTION`,
        );
        await queryRunner.query(
            `ALTER TABLE "download_link" ADD CONSTRAINT "FK_ccc89ccb01eafbae29363571130" FOREIGN KEY ("createdByUuid") REFERENCES "user"("uuid") ON DELETE SET NULL ON UPDATE NO ACTION`,
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP TABLE "download_link"`);
        // DOWNLOAD_LINK_CREATED and DOWNLOAD_LINK_USED stay in
        // file_event_type_enum: Postgres cannot drop an enum value, and the
        // events that use it are kept.
    }
}
