import { MigrationInterface, QueryRunner } from 'typeorm';

const EARLIEST = `'2000-01-01 00:00:00'`;
const LATEST = `'2100-01-01 00:00:00'`;

const outsideWindow = (column: string): string =>
    `("${column}" < ${EARLIEST} OR "${column}" >= ${LATEST})`;

/**
 * Runs `work` with the session time zone set to UTC, for the rest of the
 * migration transaction restored afterwards.
 */
const inUtc = async (
    queryRunner: QueryRunner,
    work: () => Promise<void>,
): Promise<void> => {
    const [{ zone }]: { zone: string }[] = await queryRunner.query(
        `SELECT current_setting('TimeZone') AS zone`,
    );
    await queryRunner.query(`SET LOCAL TimeZone = 'UTC'`);
    try {
        await work();
    } finally {
        await queryRunner.query(`SELECT set_config('TimeZone', $1, true)`, [
            zone,
        ]);
    }
};

/**
 * Adds `file_version_entity."recordingDurationSeconds"` and removes recording
 * dates outside [2000-01-01, 2100-01-01) UTC, the window the queue consumer
 * accepts message timestamps as dates in. Recordings in simulation time, or
 * from clocks counting from boot, were stored with dates around 1970 and would
 * stretch the recording range of their mission over decades.
 *
 * Such a version loses both dates, and `date` falls back to its upload time.
 * A recording whose start and end both lie before 2000 keeps its length as
 * `recordingDurationSeconds`; a garbage end after 2100 has none.
 *
 * The bounds are UTC. The columns are `timestamp` and hold UTC unless an
 * instance changed them to `timestamptz` already, so the comparison runs in
 * UTC either way. `updatedAt` stays as it is: no content changed.
 */
export class CleanSimTimeAndAddDuration1797400000000 implements MigrationInterface {
    name = 'CleanSimTimeAndAddDuration1797400000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "file_version_entity" ADD COLUMN IF NOT EXISTS "recordingDurationSeconds" double precision`,
        );
        await inUtc(queryRunner, async () => {
            await queryRunner.query(`
            UPDATE "file_version_entity"
            SET "recordingDurationSeconds" = CASE
                    WHEN "recordingStartDate" < ${EARLIEST}
                     AND "recordingEndDate" < ${EARLIEST}
                     AND "recordingEndDate" >= "recordingStartDate"
                    THEN EXTRACT(EPOCH FROM ("recordingEndDate" - "recordingStartDate"))
                END,
                "recordingStartDate" = NULL,
                "recordingEndDate" = NULL,
                "date" = "createdAt"
            WHERE "deletedAt" IS NULL
              AND (${outsideWindow('recordingStartDate')}
                   OR ${outsideWindow('recordingEndDate')})
        `);
        });
    }

    /** The removed dates are not restored: they were no dates. */
    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "file_version_entity" DROP COLUMN "recordingDurationSeconds"`,
        );
    }
}
