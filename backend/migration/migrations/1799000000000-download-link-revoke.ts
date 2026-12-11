import { MigrationInterface, QueryRunner } from 'typeorm';

export class DownloadLinkRevoke1799000000000 implements MigrationInterface {
    name = 'DownloadLinkRevoke1799000000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "download_link" ADD COLUMN IF NOT EXISTS "revokedAt" TIMESTAMP WITH TIME ZONE, ADD COLUMN IF NOT EXISTS "revokedByUuid" uuid`,
        );
        // Not used in this transaction, so `ADD VALUE` is enough here.
        await queryRunner.query(
            `ALTER TYPE "public"."file_event_type_enum" ADD VALUE IF NOT EXISTS 'DOWNLOAD_LINK_REVOKED'`,
        );
        await queryRunner.query(
            `ALTER TABLE "download_link" ADD CONSTRAINT "FK_3341ebbd986f6cbb9c226819920" FOREIGN KEY ("revokedByUuid") REFERENCES "user"("uuid") ON DELETE SET NULL ON UPDATE NO ACTION`,
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "download_link" DROP CONSTRAINT "FK_3341ebbd986f6cbb9c226819920"`,
        );
        await queryRunner.query(
            `ALTER TABLE "download_link" DROP COLUMN "revokedByUuid", DROP COLUMN "revokedAt"`,
        );
        // DOWNLOAD_LINK_REVOKED stays in file_event_type_enum: Postgres cannot
        // drop an enum value, and the events that use it are kept.
    }
}
