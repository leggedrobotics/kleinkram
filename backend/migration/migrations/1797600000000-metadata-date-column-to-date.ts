import { MigrationInterface, QueryRunner } from 'typeorm';

const columnType = async (
    queryRunner: QueryRunner,
    table: string,
    column: string,
): Promise<string | undefined> => {
    const rows: { type: string }[] = await queryRunner.query(
        `SELECT data_type AS "type" FROM information_schema.columns
         WHERE table_schema = current_schema() AND table_name = $1 AND column_name = $2`,
        [table, column],
    );
    return rows[0]?.type;
};

/**
 * Stores the values of DATE metadata (`metadata."DATE"`) as `date`, a
 * calendar date without time or zone. As `timestamp` they were shown in the
 * time zone of the viewer, a day early west of UTC.
 *
 * Every client stored a date as midnight UTC, so the date of the stored UTC
 * value is the date that was entered. A time some CLI versions sent along is
 * dropped. The cast runs in UTC, which only matters on an instance that made
 * the column `timestamptz` by hand; one where it is `date` already is left
 * alone.
 *
 * Cost: rewrites `metadata` under an ACCESS EXCLUSIVE lock, which blocks every
 * read of mission metadata (and with it the mission list) until the migration
 * transaction commits; well below a second for 100,000 values.
 */
export class MetadataDateColumnToDate1797600000000 implements MigrationInterface {
    name = 'MetadataDateColumnToDate1797600000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        if ((await columnType(queryRunner, 'metadata', 'DATE')) === 'date') {
            return;
        }
        const [{ zone }]: { zone: string }[] = await queryRunner.query(
            `SELECT current_setting('TimeZone') AS zone`,
        );
        await queryRunner.query(`SET LOCAL TimeZone = 'UTC'`);
        await queryRunner.query(
            `ALTER TABLE "metadata" ALTER COLUMN "DATE" TYPE date USING "DATE"::date`,
        );
        await queryRunner.query(`SELECT set_config('TimeZone', $1, true)`, [
            zone,
        ]);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "metadata" ALTER COLUMN "DATE" TYPE TIMESTAMP USING "DATE"::timestamp`,
        );
    }
}
