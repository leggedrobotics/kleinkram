import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Settles what happens to the rows that point to an access group when the
 * group is deleted:
 *
 * - `project_access` and `mission_access`: `ON DELETE RESTRICT`. The grants
 *   decide who can manage a project, so deleting a group that still has
 *   grants fails instead of silently leaving a project without a group with
 *   delete rights. `deleteAccessGroup` removes them first.
 * - `access_group_event`: no foreign key, so the audit log outlives its
 *   group. The new `groupName` column keeps the group's name, backfilled from
 *   `access_group`. Events of groups deleted before this migration were
 *   already removed by the old `ON DELETE CASCADE`.
 *
 * Every step ends in the same state wherever it runs (`IF EXISTS`,
 * `IF NOT EXISTS`, fixed constraint names), also on an instance where one of
 * them was done by hand.
 *
 * Cost: the backfill rewrites every row of `access_group_event` and runs
 * first, while only that table is locked. The constraint changes then take
 * `ACCESS EXCLUSIVE` locks on `project_access` and `mission_access` until the
 * transaction commits; adding the two foreign keys scans
 * both grant tables once. Permission checks wait for that time, which grows
 * with the number of grants and audit events.
 */
export class GroupGrantsRestrictKeepAuditLog1797200000000 implements MigrationInterface {
    name = 'GroupGrantsRestrictKeepAuditLog1797200000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "access_group_event" ADD COLUMN IF NOT EXISTS "groupName" character varying`,
        );
        // a uuid stands in for the name of an event whose group is gone,
        // possible only where the foreign key was dropped by hand
        await queryRunner.query(
            `UPDATE "access_group_event" "event" SET "groupName" = COALESCE((SELECT "accessGroup"."name" FROM "access_group" "accessGroup" WHERE "accessGroup"."uuid" = "event"."accessGroupUuid"), "event"."accessGroupUuid"::text) WHERE "event"."groupName" IS NULL`,
        );
        await queryRunner.query(
            `ALTER TABLE "access_group_event" DROP CONSTRAINT IF EXISTS "FK_20370d0ed93a530bd8c30fa06df"`,
        );
        await queryRunner.query(
            `ALTER TYPE "public"."access_group_event_type_enum" ADD VALUE IF NOT EXISTS 'DELETE_GROUP'`,
        );

        await queryRunner.query(
            `ALTER TABLE "project_access" DROP CONSTRAINT IF EXISTS "FK_dc67b017e6be874a564bc3c0d1a"`,
        );
        await queryRunner.query(
            `ALTER TABLE "mission_access" DROP CONSTRAINT IF EXISTS "FK_4c2f153a8894f810bcf56f400bb"`,
        );
        await queryRunner.query(
            `ALTER TABLE "project_access" ADD CONSTRAINT "FK_dc67b017e6be874a564bc3c0d1a" FOREIGN KEY ("accessGroupUuid") REFERENCES "access_group"("uuid") ON DELETE RESTRICT ON UPDATE NO ACTION`,
        );
        await queryRunner.query(
            `ALTER TABLE "mission_access" ADD CONSTRAINT "FK_4c2f153a8894f810bcf56f400bb" FOREIGN KEY ("accessGroupUuid") REFERENCES "access_group"("uuid") ON DELETE RESTRICT ON UPDATE NO ACTION`,
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "mission_access" DROP CONSTRAINT "FK_4c2f153a8894f810bcf56f400bb"`,
        );
        await queryRunner.query(
            `ALTER TABLE "project_access" DROP CONSTRAINT "FK_dc67b017e6be874a564bc3c0d1a"`,
        );
        await queryRunner.query(
            `ALTER TABLE "mission_access" ADD CONSTRAINT "FK_4c2f153a8894f810bcf56f400bb" FOREIGN KEY ("accessGroupUuid") REFERENCES "access_group"("uuid") ON DELETE NO ACTION ON UPDATE NO ACTION`,
        );
        await queryRunner.query(
            `ALTER TABLE "project_access" ADD CONSTRAINT "FK_dc67b017e6be874a564bc3c0d1a" FOREIGN KEY ("accessGroupUuid") REFERENCES "access_group"("uuid") ON DELETE NO ACTION ON UPDATE NO ACTION`,
        );

        // events of deleted groups cannot point to a group again; restoring
        // the cascading foreign key removes them
        await queryRunner.query(
            `DELETE FROM "access_group_event" "event" WHERE "event"."type" = 'DELETE_GROUP' OR NOT EXISTS (SELECT 1 FROM "access_group" "accessGroup" WHERE "accessGroup"."uuid" = "event"."accessGroupUuid")`,
        );
        await queryRunner.query(
            `CREATE TYPE "public"."access_group_event_type_enum_old" AS ENUM('CREATE_GROUP', 'ADD_USER', 'REMOVE_USER', 'UPDATE_EXPIRE_DATE', 'ADD_PROJECT', 'REMOVE_PROJECT', 'UPDATE_PROJECT_ACCESS', 'PROMOTE_USER', 'DEMOTE_USER')`,
        );
        await queryRunner.query(
            `ALTER TABLE "access_group_event" ALTER COLUMN "type" TYPE "public"."access_group_event_type_enum_old" USING "type"::"text"::"public"."access_group_event_type_enum_old"`,
        );
        await queryRunner.query(
            `DROP TYPE "public"."access_group_event_type_enum"`,
        );
        await queryRunner.query(
            `ALTER TYPE "public"."access_group_event_type_enum_old" RENAME TO "access_group_event_type_enum"`,
        );
        await queryRunner.query(
            `ALTER TABLE "access_group_event" DROP COLUMN "groupName"`,
        );
        await queryRunner.query(
            `ALTER TABLE "access_group_event" ADD CONSTRAINT "FK_20370d0ed93a530bd8c30fa06df" FOREIGN KEY ("accessGroupUuid") REFERENCES "access_group"("uuid") ON DELETE CASCADE ON UPDATE NO ACTION`,
        );
    }
}
