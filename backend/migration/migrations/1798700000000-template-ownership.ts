import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Gives action templates an owner (an access group or a project) and a
 * visibility.
 *
 * Existing templates go to the primary group of the user who saved their
 * first version and stay visible to everyone, so nobody gains or loses a
 * right. System templates keep no owner. The table has one row per template
 * version, so the update and the new constraints finish quickly and hold
 * their lock on `action_template` only briefly, even on a large instance.
 */
export class TemplateOwnership1798700000000 implements MigrationInterface {
    name = 'TemplateOwnership1798700000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "action_template" ADD "ownerGroupUuid" uuid`,
        );
        await queryRunner.query(
            `ALTER TABLE "action_template" ADD "ownerProjectUuid" uuid`,
        );
        await queryRunner.query(
            `CREATE TYPE "public"."action_template_visibility_enum" AS ENUM('EVERYONE', 'OWNER')`,
        );
        await queryRunner.query(
            `ALTER TABLE "action_template" ADD "visibility" "public"."action_template_visibility_enum" NOT NULL DEFAULT 'EVERYONE'`,
        );
        await queryRunner.query(
            `CREATE INDEX "IDX_action_template_owner_group" ON "action_template"  ("ownerGroupUuid") `,
        );
        await queryRunner.query(
            `CREATE INDEX "IDX_action_template_owner_project" ON "action_template"  ("ownerProjectUuid") `,
        );
        await queryRunner.query(
            `ALTER TABLE "action_template" ADD CONSTRAINT "CHK_action_template_single_owner" CHECK ("ownerGroupUuid" IS NULL OR "ownerProjectUuid" IS NULL)`,
        );
        await queryRunner.query(
            `ALTER TABLE "action_template" ADD CONSTRAINT "FK_b11fce7944ed96ad6df3ab44a69" FOREIGN KEY ("ownerGroupUuid") REFERENCES "access_group"("uuid") ON DELETE SET NULL ON UPDATE NO ACTION`,
        );
        await queryRunner.query(
            `ALTER TABLE "action_template" ADD CONSTRAINT "FK_5a2d9ebbbf7063647d92e645a2a" FOREIGN KEY ("ownerProjectUuid") REFERENCES "project"("uuid") ON DELETE SET NULL ON UPDATE NO ACTION`,
        );
        await queryRunner.query(`
            UPDATE "action_template" "template"
            SET "ownerGroupUuid" = "primaryGroup"."uuid"
            FROM (
                SELECT DISTINCT ON ("name") "name", "creatorUuid"
                FROM "action_template"
                ORDER BY "name", "version" ASC
            ) "firstVersion"
            INNER JOIN "group_membership" "membership"
                ON "membership"."userUuid" = "firstVersion"."creatorUuid"
                AND "membership"."deletedAt" IS NULL
            INNER JOIN "access_group" "primaryGroup"
                ON "primaryGroup"."uuid" = "membership"."accessGroupUuid"
                AND "primaryGroup"."type" = 'PRIMARY'
                AND "primaryGroup"."deletedAt" IS NULL
            WHERE "template"."name" = "firstVersion"."name"
                AND "template"."isSystem" = false
        `);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "action_template" DROP CONSTRAINT "FK_5a2d9ebbbf7063647d92e645a2a"`,
        );
        await queryRunner.query(
            `ALTER TABLE "action_template" DROP CONSTRAINT "FK_b11fce7944ed96ad6df3ab44a69"`,
        );
        await queryRunner.query(
            `ALTER TABLE "action_template" DROP CONSTRAINT "CHK_action_template_single_owner"`,
        );
        await queryRunner.query(
            `DROP INDEX "public"."IDX_action_template_owner_project"`,
        );
        await queryRunner.query(
            `DROP INDEX "public"."IDX_action_template_owner_group"`,
        );
        await queryRunner.query(
            `ALTER TABLE "action_template" DROP COLUMN "visibility"`,
        );
        await queryRunner.query(
            `DROP TYPE "public"."action_template_visibility_enum"`,
        );
        await queryRunner.query(
            `ALTER TABLE "action_template" DROP COLUMN "ownerProjectUuid"`,
        );
        await queryRunner.query(
            `ALTER TABLE "action_template" DROP COLUMN "ownerGroupUuid"`,
        );
    }
}
