import { MigrationInterface, QueryRunner } from 'typeorm';

const INDEXES = [
    {
        name: 'no_duplicated_user_in_access_group',
        table: 'group_membership',
        columns: ['accessGroupUuid', 'userUuid'],
    },
    {
        name: 'no_duplicated_access_groups_per_project',
        table: 'project_access',
        columns: ['accessGroupUuid', 'projectUuid'],
    },
    {
        name: 'no_duplicated_access_groups_per_mission',
        table: 'mission_access',
        columns: ['accessGroupUuid', 'missionUuid'],
    },
] as const;

const quotedColumns = (columns: readonly string[]): string =>
    columns.map((column) => `"${column}"`).join(', ');

/**
 * Makes the uniqueness of group memberships and access grants ignore
 * soft-deleted rows, as `unique_access_group_name` does. TypeORM's existence
 * checks skip soft-deleted rows, so a full unique constraint let a leftover
 * soft-deleted row block re-adding the same member or grant.
 *
 * `up` drops the constraint or index under either form, so it ends in the
 * same state whether an instance has the original constraint, a partial
 * index created by hand, or neither. Soft-deleted rows are kept.
 *
 * Deploy the backend that ships with this migration first, then run it. The
 * project access upsert of older backends names no index predicate, so it
 * matches no conflict target once the index is partial and fails with a 500.
 * The new upsert matches both the full constraint and the partial index.
 */
export class PartialUniqueAccessConstraints1797000000000 implements MigrationInterface {
    name = 'PartialUniqueAccessConstraints1797000000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        for (const { name, table, columns } of INDEXES) {
            await queryRunner.query(
                `ALTER TABLE "${table}" DROP CONSTRAINT IF EXISTS "${name}"`,
            );
            await queryRunner.query(`DROP INDEX IF EXISTS "${name}"`);
            await queryRunner.query(
                `CREATE UNIQUE INDEX "${name}" ON "${table}" (${quotedColumns(columns)}) WHERE "deletedAt" IS NULL`,
            );
        }
    }

    /**
     * The full constraint fails on soft-deleted rows that share their key with
     * another row, so those are hard-deleted first. Per key, the live row is
     * kept, otherwise the most recently deleted one.
     */
    public async down(queryRunner: QueryRunner): Promise<void> {
        for (const { name, table, columns } of [...INDEXES].reverse()) {
            await queryRunner.query(`DROP INDEX IF EXISTS "${name}"`);
            await queryRunner.query(
                `DELETE FROM "${table}" WHERE "uuid" IN (
                    SELECT "uuid" FROM (
                        SELECT "uuid", ROW_NUMBER() OVER (
                            PARTITION BY ${quotedColumns(columns)}
                            ORDER BY "deletedAt" DESC NULLS FIRST, "uuid"
                        ) AS "rank"
                        FROM "${table}"
                    ) AS "ranked"
                    WHERE "rank" > 1
                )`,
            );
            await queryRunner.query(
                `ALTER TABLE "${table}" ADD CONSTRAINT "${name}" UNIQUE (${quotedColumns(columns)})`,
            );
        }
    }
}
