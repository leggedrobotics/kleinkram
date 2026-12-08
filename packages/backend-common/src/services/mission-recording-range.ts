import { FileState } from '@kleinkram/shared';
import { EntityManager } from 'typeorm';

/**
 * The recording range of each mission over the current versions of its files.
 * Only versions with a start count: an end without a start is a bound we
 * cannot place the recording by.
 */
export const MISSION_RECORDING_RANGE_SQL = `
    SELECT f."missionUuid" AS "missionUuid",
           MIN(v."recordingStartDate") AS "start",
           MAX(COALESCE(v."recordingEndDate", v."recordingStartDate")) AS "end"
    FROM "file_entity" f
    JOIN "file_version_entity" v ON v."uuid" = f."activeVersionUuid"
    WHERE f."deletedAt" IS NULL
      AND v."deletedAt" IS NULL
      AND v."state" <> '${FileState.CANCELED}'
      AND v."recordingStartDate" IS NOT NULL`;

/**
 * Recomputes the cached `recordingStartDate` / `recordingEndDate` of the given
 * missions from their files. Call it after every write that changes which
 * files a mission has or what their current versions recorded.
 *
 * The missions are locked in the order of their uuids, so two moves between
 * the same missions in opposite directions cannot deadlock. The files are read
 * in a statement after the lock: under read committed each statement reads its
 * own snapshot, so that one sees every change committed by a transaction that
 * held the lock before. `updatedAt` is left alone: the range is derived data,
 * and a new range is no edit of the mission. Rows whose range did not change
 * are not written.
 */
export const recomputeMissionRecordingRange = async (
    manager: EntityManager,
    missionUuids: readonly (string | null | undefined)[],
): Promise<void> => {
    const uuids = [
        ...new Set(
            missionUuids.filter(
                (uuid): uuid is string => typeof uuid === 'string',
            ),
        ),
    ];
    if (uuids.length === 0) return;

    await manager.transaction(async (transaction) => {
        await transaction.query(
            `SELECT 1 FROM "mission"
             WHERE "uuid" = ANY($1::uuid[])
             ORDER BY "uuid"
             FOR NO KEY UPDATE`,
            [uuids],
        );
        await transaction.query(
            `WITH "range" AS (
                ${MISSION_RECORDING_RANGE_SQL}
                  AND f."missionUuid" = ANY($1::uuid[])
                GROUP BY f."missionUuid"
            )
            UPDATE "mission" m
            SET "recordingStartDate" = "range"."start",
                "recordingEndDate" = "range"."end"
            FROM unnest($1::uuid[]) AS "target"("uuid")
            LEFT JOIN "range" ON "range"."missionUuid" = "target"."uuid"
            WHERE m."uuid" = "target"."uuid"
              AND (m."recordingStartDate" IS DISTINCT FROM "range"."start"
                   OR m."recordingEndDate" IS DISTINCT FROM "range"."end")`,
            [uuids],
        );
    });
};

/** {@link recomputeMissionRecordingRange} for the missions of these files. */
export const recomputeRecordingRangeOfFiles = async (
    manager: EntityManager,
    fileUuids: readonly string[],
): Promise<void> => {
    if (fileUuids.length === 0) return;
    const rows: { missionUuid: string }[] = await manager.query(
        `SELECT DISTINCT "missionUuid" FROM "file_entity"
         WHERE "uuid" = ANY($1::uuid[])`,
        [[...new Set(fileUuids)]],
    );
    await recomputeMissionRecordingRange(
        manager,
        rows.map((row) => row.missionUuid),
    );
};

/**
 * The missions the files are in, with the file rows locked until the
 * transaction ends: a move or delete that recomputes these missions then
 * covers the mission each file is really taken out of, even when another
 * request moved it after the caller loaded it.
 */
export const lockMissionsOfFiles = async (
    manager: EntityManager,
    fileUuids: readonly string[],
): Promise<string[]> => {
    if (fileUuids.length === 0) return [];
    const rows: { missionUuid: string }[] = await manager.query(
        `SELECT "missionUuid" FROM "file_entity"
         WHERE "uuid" = ANY($1::uuid[])
         ORDER BY "uuid"
         FOR NO KEY UPDATE`,
        [[...new Set(fileUuids)]],
    );
    return [...new Set(rows.map((row) => row.missionUuid))];
};

/**
 * Missions whose cached range differs from their files, at most `limit` of
 * them. What the recording-times backfill reconciles on every run, so that a
 * range that drifted (a write path that missed the recompute, a fix by hand in
 * the database) does not stay wrong.
 */
export const findMissionsWithStaleRecordingRange = async (
    manager: EntityManager,
    limit: number,
): Promise<string[]> => {
    const rows: { uuid: string }[] = await manager.query(
        `SELECT m."uuid" FROM "mission" m
         LEFT JOIN (
            ${MISSION_RECORDING_RANGE_SQL}
            GROUP BY f."missionUuid"
         ) "range" ON "range"."missionUuid" = m."uuid"
         WHERE m."deletedAt" IS NULL
           AND (m."recordingStartDate" IS DISTINCT FROM "range"."start"
                OR m."recordingEndDate" IS DISTINCT FROM "range"."end")
         LIMIT $1`,
        [limit],
    );
    return rows.map((row) => row.uuid);
};
