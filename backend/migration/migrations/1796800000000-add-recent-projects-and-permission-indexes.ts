import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Indexes for the recent projects (`GET /projects/recent`) and the permission
 * checks (`GET /users/me/permissions` and every project access lookup):
 *
 * - `file_entity ("missionUuid", "updatedAt")` and
 *   `file_entity ("updatedAt", "missionUuid")`, both only for files that are
 *   not deleted: the latest file of a mission, and the files newest first.
 * - `mission ("projectUuid")`, under the name it had before
 *   `1767946605375-recreate-indexes` dropped it.
 * - `group_membership ("userUuid")`: the unique index on
 *   `("accessGroupUuid", "userUuid")` does not serve lookups by user.
 * - `access_group ("type")`: the project access view looks up the public
 *   group by type.
 *
 * Each plain `CREATE INDEX` blocks writes to its table while it builds; on the
 * RSL instance (28,000 files) each took less than 20 ms.
 */
export class AddRecentProjectsAndPermissionIndexes1796800000000 implements MigrationInterface {
    name = 'AddRecentProjectsAndPermissionIndexes1796800000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `CREATE INDEX "IDX_file_entity_active_mission_updated" ON "file_entity" ("missionUuid", "updatedAt") WHERE "deletedAt" IS NULL`,
        );
        await queryRunner.query(
            `CREATE INDEX "IDX_file_entity_active_updated" ON "file_entity" ("updatedAt", "missionUuid") WHERE "deletedAt" IS NULL`,
        );
        await queryRunner.query(
            `CREATE INDEX "IDX_6d71c0142267fbeaba6cae0e5d" ON "mission" ("projectUuid") `,
        );
        await queryRunner.query(
            `CREATE INDEX "IDX_group_membership_user" ON "group_membership" ("userUuid") `,
        );
        await queryRunner.query(
            `CREATE INDEX "IDX_access_group_type" ON "access_group" ("type") `,
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP INDEX "public"."IDX_access_group_type"`);
        await queryRunner.query(
            `DROP INDEX "public"."IDX_group_membership_user"`,
        );
        await queryRunner.query(
            `DROP INDEX "public"."IDX_6d71c0142267fbeaba6cae0e5d"`,
        );
        await queryRunner.query(
            `DROP INDEX "public"."IDX_file_entity_active_updated"`,
        );
        await queryRunner.query(
            `DROP INDEX "public"."IDX_file_entity_active_mission_updated"`,
        );
    }
}
