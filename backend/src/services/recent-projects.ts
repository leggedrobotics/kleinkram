import { EntityManager } from 'typeorm';

/**
 * Above this many readable missions, looking up the latest file of each mission
 * costs more than walking the files newest first (see
 * {@link findRecentProjects}).
 */
export const PER_MISSION_LOOKUP_THRESHOLD = 100;

export interface RecentProjectRow {
    projectUuid: string;
    name: string;
    description: string;
    createdAt: Date;
    latestUpdate: Date;
}

/**
 * `$1` holds the readable projects; without it every project is readable.
 */
function readableFilter(column: string, restricted: boolean): string {
    return restricted ? `AND ${column} = ANY($1::uuid[])` : '';
}

/**
 * Latest change of each readable project: of the project itself, its missions
 * and the files in them. Deleted missions and files do not count.
 */
function ownActivity(restricted: boolean): string {
    return `
        SELECT "project"."uuid",
               GREATEST("project"."updatedAt", MAX("mission"."updatedAt")) AS "updatedAt"
        FROM "project" "project"
        LEFT JOIN "mission" "mission"
            ON "mission"."projectUuid" = "project"."uuid" AND "mission"."deletedAt" IS NULL
        WHERE "project"."deletedAt" IS NULL ${readableFilter('"project"."uuid"', restricted)}
        GROUP BY "project"."uuid"`;
}

/**
 * Looks up the latest file of every mission of the readable projects
 * (index-only, one index lookup per mission).
 */
function probeMissionsQuery(restricted: boolean, take: string): string {
    return `
        WITH "own" AS (${ownActivity(restricted)}),
        "files" AS (
            SELECT "mission"."projectUuid", MAX("latest"."updatedAt") AS "updatedAt"
            FROM "mission" "mission"
            CROSS JOIN LATERAL (
                SELECT MAX("file"."updatedAt") AS "updatedAt"
                FROM "file_entity" "file"
                WHERE "file"."missionUuid" = "mission"."uuid" AND "file"."deletedAt" IS NULL
            ) "latest"
            WHERE "mission"."deletedAt" IS NULL ${readableFilter('"mission"."projectUuid"', restricted)}
            GROUP BY "mission"."projectUuid"
        )
        ${selectTop(take)}`;
}

/**
 * Walks the files newest first and collects the projects they belong to, until
 * it has found `take` readable projects. Each step skips the files of the
 * projects found so far, so it reads about one index page per project.
 *
 * The walk finds the latest file of the `take` projects with the most recent
 * files. A project it did not reach has no file newer than those, so only the
 * changes to it and its missions can put it among the `take` most recent ones,
 * and `own` has those for every project.
 */
function walkFilesQuery(restricted: boolean, take: string): string {
    const step = (filesNotAfter: string, seen: string): string => `
        SELECT "file"."updatedAt", "mission"."projectUuid",
               ${seen} || "mission"."projectUuid" AS "seen"
        FROM "file_entity" "file"
        JOIN "mission" "mission"
            ON "mission"."uuid" = "file"."missionUuid" AND "mission"."deletedAt" IS NULL
        WHERE "file"."deletedAt" IS NULL ${filesNotAfter}
            ${readableFilter('"mission"."projectUuid"', restricted)}
            AND "mission"."projectUuid" <> ALL (${seen})
        ORDER BY "file"."updatedAt" DESC
        LIMIT 1`;
    return `
        WITH RECURSIVE "own" AS (${ownActivity(restricted)}),
        "files" AS (
            (${step('', `'{}'::uuid[]`)})
            UNION ALL
            SELECT "next".*
            FROM "files" "previous"
            CROSS JOIN LATERAL (${step(
                'AND "file"."updatedAt" <= "previous"."updatedAt"',
                '"previous"."seen"',
            )}) "next"
            WHERE cardinality("previous"."seen") < ${take}
        )
        ${selectTop(take)}`;
}

function selectTop(take: string): string {
    return `
        SELECT "project"."uuid" AS "projectUuid",
               "project"."name" AS "name",
               "project"."description" AS "description",
               "project"."createdAt" AS "createdAt",
               GREATEST("own"."updatedAt", "files"."updatedAt") AS "latestUpdate"
        FROM "own"
        JOIN "project" "project" ON "project"."uuid" = "own"."uuid"
        LEFT JOIN "files" ON "files"."projectUuid" = "own"."uuid"
        ORDER BY "latestUpdate" DESC NULLS LAST, "project"."uuid"
        LIMIT ${take}`;
}

/**
 * The `take` projects with the most recent changes to the project, its
 * missions or their files.
 *
 * Both strategies read only small partial indexes on `file_entity`, never its
 * rows. Probing every mission costs one index lookup per mission, so it is used
 * for users who can read few missions. Walking the files costs about one index
 * page per project found, as long as the readable projects have recent files;
 * for a user who can read only a few inactive projects it would walk most of
 * the index, hence the switch.
 *
 * @param readableProjectUuids the projects the user can read; `undefined` for
 *     admins, who can read every project
 */
export async function findRecentProjects(
    manager: EntityManager,
    take: number,
    readableProjectUuids: string[] | undefined,
): Promise<RecentProjectRow[]> {
    const restricted = readableProjectUuids !== undefined;
    if (restricted && readableProjectUuids.length === 0) return [];

    const parameters: unknown[] = restricted ? [readableProjectUuids] : [];
    const takeParameter = restricted ? '$2' : '$1';

    const [{ missions }] = (await manager.query(
        `SELECT count(*)::int AS "missions" FROM "mission" "mission"
         WHERE "mission"."deletedAt" IS NULL ${readableFilter('"mission"."projectUuid"', restricted)}`,
        parameters,
    )) as [{ missions: number }];

    const query =
        missions <= PER_MISSION_LOOKUP_THRESHOLD
            ? probeMissionsQuery(restricted, takeParameter)
            : walkFilesQuery(restricted, takeParameter);
    return (await manager.query(query, [
        ...parameters,
        take,
    ])) as RecentProjectRow[];
}
