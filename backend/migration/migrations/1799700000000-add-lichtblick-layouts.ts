import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Adds the layouts the embedded Lichtblick shares with a project, and the
 * users' stars on them.
 *
 * Only creates tables, so it runs in milliseconds on any instance; the
 * foreign keys briefly lock `project` and `user`, which hold no rows of the
 * new tables to check.
 */
export class AddLichtblickLayouts1799700000000 implements MigrationInterface {
    name = 'AddLichtblickLayouts1799700000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `CREATE TABLE "lichtblick_layout" ("uuid" uuid NOT NULL DEFAULT uuid_generate_v4(), "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "deletedAt" TIMESTAMP WITH TIME ZONE, "layoutId" uuid NOT NULL, "name" character varying(255) NOT NULL, "data" jsonb NOT NULL, "projectUuid" uuid NOT NULL, "creatorUuid" uuid, CONSTRAINT "PK_0449324a6539ecd8a2034477c14" PRIMARY KEY ("uuid"))`,
        );
        await queryRunner.query(
            `CREATE INDEX "IDX_1149c4b881034dae7d9b37c0fa" ON "lichtblick_layout"  ("deletedAt") `,
        );
        await queryRunner.query(
            `CREATE UNIQUE INDEX "unique_lichtblick_layout_per_project" ON "lichtblick_layout"  ("projectUuid", "layoutId") WHERE "deletedAt" IS NULL`,
        );
        await queryRunner.query(
            `CREATE TABLE "lichtblick_layout_favorite" ("uuid" uuid NOT NULL DEFAULT uuid_generate_v4(), "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "deletedAt" TIMESTAMP WITH TIME ZONE, "userUuid" uuid NOT NULL, "layoutUuid" uuid NOT NULL, CONSTRAINT "PK_f3df8bafa7c41b51f94245ace8a" PRIMARY KEY ("uuid"))`,
        );
        await queryRunner.query(
            `CREATE INDEX "IDX_f25cec5155c3695cffc310f64d" ON "lichtblick_layout_favorite"  ("deletedAt") `,
        );
        await queryRunner.query(
            `CREATE UNIQUE INDEX "unique_lichtblick_layout_favorite_per_user" ON "lichtblick_layout_favorite"  ("userUuid", "layoutUuid") WHERE "deletedAt" IS NULL`,
        );
        await queryRunner.query(
            `ALTER TABLE "lichtblick_layout" ADD CONSTRAINT "FK_b53f28cc4b642d0445e73f48697" FOREIGN KEY ("projectUuid") REFERENCES "project"("uuid") ON DELETE CASCADE ON UPDATE NO ACTION`,
        );
        await queryRunner.query(
            `ALTER TABLE "lichtblick_layout" ADD CONSTRAINT "FK_c292da4335a4b3965b01b3bfd0e" FOREIGN KEY ("creatorUuid") REFERENCES "user"("uuid") ON DELETE SET NULL ON UPDATE NO ACTION`,
        );
        await queryRunner.query(
            `ALTER TABLE "lichtblick_layout_favorite" ADD CONSTRAINT "FK_f7665d78297eec62b4904477580" FOREIGN KEY ("userUuid") REFERENCES "user"("uuid") ON DELETE CASCADE ON UPDATE NO ACTION`,
        );
        await queryRunner.query(
            `ALTER TABLE "lichtblick_layout_favorite" ADD CONSTRAINT "FK_6be416e893485b07729cfa8af56" FOREIGN KEY ("layoutUuid") REFERENCES "lichtblick_layout"("uuid") ON DELETE CASCADE ON UPDATE NO ACTION`,
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "lichtblick_layout_favorite" DROP CONSTRAINT "FK_6be416e893485b07729cfa8af56"`,
        );
        await queryRunner.query(
            `ALTER TABLE "lichtblick_layout_favorite" DROP CONSTRAINT "FK_f7665d78297eec62b4904477580"`,
        );
        await queryRunner.query(
            `ALTER TABLE "lichtblick_layout" DROP CONSTRAINT "FK_c292da4335a4b3965b01b3bfd0e"`,
        );
        await queryRunner.query(
            `ALTER TABLE "lichtblick_layout" DROP CONSTRAINT "FK_b53f28cc4b642d0445e73f48697"`,
        );
        await queryRunner.query(
            `DROP INDEX "public"."unique_lichtblick_layout_favorite_per_user"`,
        );
        await queryRunner.query(
            `DROP INDEX "public"."IDX_f25cec5155c3695cffc310f64d"`,
        );
        await queryRunner.query(`DROP TABLE "lichtblick_layout_favorite"`);
        await queryRunner.query(
            `DROP INDEX "public"."unique_lichtblick_layout_per_project"`,
        );
        await queryRunner.query(
            `DROP INDEX "public"."IDX_1149c4b881034dae7d9b37c0fa"`,
        );
        await queryRunner.query(`DROP TABLE "lichtblick_layout"`);
    }
}
