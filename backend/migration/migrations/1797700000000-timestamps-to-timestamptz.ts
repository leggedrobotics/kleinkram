import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The tables of the entities that extend `BaseEntity`, and of `BaseEntity`
 * itself, which TypeORM creates as well.
 */
const BASE_ENTITY_TABLES = [
    'access_group',
    'account',
    'action',
    'action_runner',
    'action_template',
    'action_trigger',
    'apikey',
    'base_entity',
    'category',
    'file_entity',
    'file_version_entity',
    'group_membership',
    'ingestion_job',
    'metadata',
    'metadata_type',
    'mission',
    'mission_access',
    'project',
    'project_access',
    'project_readme',
    'project_star',
    'topic',
    'upload',
    'user',
    'worker',
];

const BASE_ENTITY_COLUMNS = ['createdAt', 'updatedAt', 'deletedAt'];

const FILE_VERSION_COLUMNS = [
    'date',
    'recordingStartDate',
    'recordingEndDate',
    'recordingTimesCheckedAt',
    'inactiveSince',
    'purgeAfter',
    'purgedAt',
];

const columnsOf = (table: string): string[] =>
    table === 'file_version_entity'
        ? [...BASE_ENTITY_COLUMNS, ...FILE_VERSION_COLUMNS]
        : BASE_ENTITY_COLUMNS;

interface Dependent {
    name: string;
    table: string;
    definition: string;
}

/**
 * Turns the `timestamp` columns of `BaseEntity` (`createdAt`, `updatedAt`,
 * `deletedAt` of every table) and the timestamps of `file_version_entity`
 * into `timestamptz`. Every value is UTC already; with the session time zone
 * set to UTC and no `USING` clause, Postgres reinterprets them as UTC without
 * rewriting the tables (Postgres 12 and later). It rebuilds the indexes that
 * contain one of the columns or name it in their predicate, such as the
 * partial indexes on `"deletedAt" IS NULL`.
 *
 * Postgres refuses to change the type of a column a view or a trigger
 * depends on: the access views read `deletedAt`, and the `check_current_version`
 * triggers fire on updates of it. Those are dropped and recreated from their
 * own definitions, so they come back as each instance has them.
 *
 * Columns that are `timestamptz` already are skipped, so an instance where
 * some were changed by hand ends in the same state. The columns of the
 * previous `file_entity` layout stay `timestamp`: they are dropped soon.
 *
 * Cost: an ACCESS EXCLUSIVE lock on every table, held until the migration
 * transaction commits, plus the time to rebuild those indexes. The
 * views are gone until then, which blocks permission checks for that time.
 */
export class TimestampsToTimestamptz1797700000000 implements MigrationInterface {
    name = 'TimestampsToTimestamptz1797700000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await this.changeType(
            queryRunner,
            'timestamp without time zone',
            'TIMESTAMP WITH TIME ZONE',
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await this.changeType(
            queryRunner,
            'timestamp with time zone',
            'TIMESTAMP',
        );
    }

    private async changeType(
        queryRunner: QueryRunner,
        from: string,
        to: string,
    ): Promise<void> {
        const [{ zone }]: { zone: string }[] = await queryRunner.query(
            `SELECT current_setting('TimeZone') AS zone`,
        );
        await queryRunner.query(`SET LOCAL TimeZone = 'UTC'`);

        const columns: { table: string; column: string }[] =
            await queryRunner.query(
                `SELECT table_name AS "table", column_name AS "column"
                 FROM information_schema.columns
                 WHERE table_schema = current_schema()
                   AND data_type = $1
                   AND table_name = ANY($2::text[])`,
                [from, BASE_ENTITY_TABLES],
            );
        const byTable = new Map<string, string[]>();
        for (const { table, column } of columns) {
            if (!columnsOf(table).includes(column)) continue;
            byTable.set(table, [...(byTable.get(table) ?? []), column]);
        }

        if (byTable.size > 0) {
            const tables = [...byTable.keys()];
            const views = await this.dependentViews(queryRunner, tables);
            const triggers = await this.dependentTriggers(queryRunner, tables);

            for (const trigger of triggers) {
                await queryRunner.query(
                    `DROP TRIGGER "${trigger.name}" ON "${trigger.table}"`,
                );
            }
            for (const view of views) {
                await queryRunner.query(`DROP VIEW ${view.name}`);
            }

            // one statement per table: its columns are changed together
            for (const [table, tableColumns] of byTable) {
                await queryRunner.query(
                    `ALTER TABLE "${table}" ${tableColumns
                        .map((column) => `ALTER COLUMN "${column}" TYPE ${to}`)
                        .join(', ')}`,
                );
            }

            for (const view of views) {
                await queryRunner.query(
                    `CREATE VIEW ${view.name} AS ${view.definition}`,
                );
            }
            for (const trigger of triggers) {
                await queryRunner.query(trigger.definition);
            }
        }

        await queryRunner.query(`SELECT set_config('TimeZone', $1, true)`, [
            zone,
        ]);
    }

    /** Views that read any column of the tables, by their qualified name. */
    private dependentViews(
        queryRunner: QueryRunner,
        tables: string[],
    ): Promise<Dependent[]> {
        return queryRunner.query(
            `SELECT DISTINCT
                    quote_ident(view_namespace.nspname) || '.' || quote_ident(view.relname) AS "name",
                    '' AS "table",
                    pg_get_viewdef(view.oid) AS "definition"
             FROM pg_depend dependency
             JOIN pg_rewrite rule ON rule.oid = dependency.objid
             JOIN pg_class view ON view.oid = rule.ev_class AND view.relkind = 'v'
             JOIN pg_namespace view_namespace ON view_namespace.oid = view.relnamespace
             JOIN pg_class source ON source.oid = dependency.refobjid
             JOIN pg_namespace namespace ON namespace.oid = source.relnamespace
             WHERE dependency.classid = 'pg_rewrite'::regclass
               AND view.oid <> source.oid
               AND namespace.nspname = current_schema()
               AND source.relname = ANY($1::text[])`,
            [tables],
        );
    }

    /**
     * Triggers that name a column of the tables, in `UPDATE OF` or `WHEN`.
     * Triggers that only run a function do not depend on any column.
     */
    private dependentTriggers(
        queryRunner: QueryRunner,
        tables: string[],
    ): Promise<Dependent[]> {
        return queryRunner.query(
            `SELECT DISTINCT trigger.tgname AS "name", source.relname AS "table",
                    pg_get_triggerdef(trigger.oid) AS "definition"
             FROM pg_depend dependency
             JOIN pg_trigger trigger ON trigger.oid = dependency.objid
             JOIN pg_class source ON source.oid = dependency.refobjid
             JOIN pg_namespace namespace ON namespace.oid = source.relnamespace
             WHERE dependency.classid = 'pg_trigger'::regclass
               AND dependency.refobjsubid > 0
               AND NOT trigger.tgisinternal
               AND namespace.nspname = current_schema()
               AND source.relname = ANY($1::text[])`,
            [tables],
        );
    }
}
