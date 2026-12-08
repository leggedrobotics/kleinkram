import { MigrationInterface, QueryRunner } from 'typeorm';

/** Missions per backfill statement. */
const CHUNK_SIZE = 5000;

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
 * Adds the cached recording range of a mission, `mission."recordingStartDate"`
 * and `"recordingEndDate"`, fills it from the files, and indexes it together
 * with the project for sorting and filtering the mission list. Also indexes
 * `file_version_entity."recordingStartDate"`, which the file list sorts by.
 *
 * The range is the earliest start and the latest end (or start, without an
 * end) over the current versions of the files of the mission that are not
 * deleted or canceled and have a start. The backend keeps it up to date with
 * `recomputeMissionRecordingRange`.
 *
 * The file columns are `timestamp` and hold UTC, so the range is computed in
 * UTC to store the same instants in the `timestamptz` columns. The backfill
 * runs in chunks of missions, ordered by uuid; `updatedAt` stays as it is.
 * `IF NOT EXISTS` everywhere, so an instance where a step was done by hand
 * ends in the same state.
 */
export class AddMissionRecordingRange1797500000000 implements MigrationInterface {
    name = 'AddMissionRecordingRange1797500000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "mission"
             ADD COLUMN IF NOT EXISTS "recordingStartDate" TIMESTAMP WITH TIME ZONE,
             ADD COLUMN IF NOT EXISTS "recordingEndDate" TIMESTAMP WITH TIME ZONE`,
        );

        await inUtc(queryRunner, async () => {
            let after = '00000000-0000-0000-0000-000000000000';
            for (;;) {
                const rows: { last: string | null }[] = await queryRunner.query(
                    `WITH "chunk" AS (
                        SELECT "uuid" FROM "mission"
                        WHERE "uuid" > $1
                        ORDER BY "uuid"
                        LIMIT $2
                    ), "range" AS (
                        SELECT f."missionUuid" AS "missionUuid",
                               MIN(v."recordingStartDate") AS "start",
                               MAX(COALESCE(v."recordingEndDate", v."recordingStartDate")) AS "end"
                        FROM "file_entity" f
                        JOIN "file_version_entity" v ON v."uuid" = f."activeVersionUuid"
                        WHERE f."missionUuid" IN (SELECT "uuid" FROM "chunk")
                          AND f."deletedAt" IS NULL
                          AND v."deletedAt" IS NULL
                          AND v."state" <> 'CANCELED'
                          AND v."recordingStartDate" IS NOT NULL
                        GROUP BY f."missionUuid"
                    ), "updated" AS (
                        UPDATE "mission" m
                        SET "recordingStartDate" = "range"."start",
                            "recordingEndDate" = "range"."end"
                        FROM "chunk"
                        LEFT JOIN "range" ON "range"."missionUuid" = "chunk"."uuid"
                        WHERE m."uuid" = "chunk"."uuid"
                          AND (m."recordingStartDate" IS DISTINCT FROM "range"."start"
                               OR m."recordingEndDate" IS DISTINCT FROM "range"."end")
                    )
                    SELECT MAX("uuid"::text) AS "last" FROM "chunk"`,
                    [after, CHUNK_SIZE],
                );
                const last = rows[0]?.last;
                if (!last) break;
                after = last;
            }
        });

        await queryRunner.query(
            `CREATE INDEX IF NOT EXISTS "IDX_mission_project_recording_start" ON "mission" ("projectUuid", "recordingStartDate") WHERE "deletedAt" IS NULL`,
        );
        await queryRunner.query(
            `CREATE INDEX IF NOT EXISTS "IDX_file_version_recording_start" ON "file_version_entity" ("recordingStartDate") WHERE "deletedAt" IS NULL`,
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `DROP INDEX IF EXISTS "IDX_file_version_recording_start"`,
        );
        await queryRunner.query(
            `DROP INDEX IF EXISTS "IDX_mission_project_recording_start"`,
        );
        await queryRunner.query(
            `ALTER TABLE "mission" DROP COLUMN "recordingEndDate", DROP COLUMN "recordingStartDate"`,
        );
    }
}
