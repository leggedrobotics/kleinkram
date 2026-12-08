import { AccessGroupType } from '@kleinkram/shared';
import type { ObjectLiteral, SelectQueryBuilder } from 'typeorm';

const active = (alias: string): string =>
    `"${alias}"."deletedAt" IS NULL AND ("${alias}"."expirationDate" IS NULL OR "${alias}"."expirationDate" > NOW())`;

/**
 * SQL subquery (one `userUuid` column) of the users a requester already works
 * with, bound to the `:requesterUuid` parameter:
 *
 * - the members of the custom and affiliation groups the requester is in;
 * - the users with their own grant, or a grant through a custom group, on a
 *   project the requester also has a grant on. Deleting a project keeps its
 *   grants, so deleted projects are skipped.
 *
 * Grants of the public group connect nobody, and grants of affiliation groups
 * only connect their members to the project, not to each other's colleagues.
 * Searches of users without an affiliation group list names only from this
 * set, so a guest cannot browse the instance's user list.
 */
export const KNOWN_USERS_SQL = `
    SELECT "other"."userUuid"
    FROM "group_membership" "own"
    INNER JOIN "access_group" "sharedGroup"
        ON "sharedGroup"."uuid" = "own"."accessGroupUuid"
        AND "sharedGroup"."deletedAt" IS NULL
        AND "sharedGroup"."type" IN ('${AccessGroupType.CUSTOM}', '${AccessGroupType.AFFILIATION}')
    INNER JOIN "group_membership" "other"
        ON "other"."accessGroupUuid" = "sharedGroup"."uuid" AND ${active('other')}
    WHERE "own"."userUuid" = :requesterUuid AND ${active('own')}
    UNION
    SELECT "other"."userUuid"
    FROM "group_membership" "own"
    INNER JOIN "access_group" "ownGroup"
        ON "ownGroup"."uuid" = "own"."accessGroupUuid"
        AND "ownGroup"."deletedAt" IS NULL
        AND "ownGroup"."type" <> '${AccessGroupType.PUBLIC}'
    INNER JOIN "project_access" "ownGrant"
        ON "ownGrant"."accessGroupUuid" = "ownGroup"."uuid" AND ${active('ownGrant')}
    INNER JOIN "project" "sharedProject"
        ON "sharedProject"."uuid" = "ownGrant"."projectUuid"
        AND "sharedProject"."deletedAt" IS NULL
    INNER JOIN "project_access" "otherGrant"
        ON "otherGrant"."projectUuid" = "ownGrant"."projectUuid" AND ${active('otherGrant')}
    INNER JOIN "access_group" "otherGroup"
        ON "otherGroup"."uuid" = "otherGrant"."accessGroupUuid"
        AND "otherGroup"."deletedAt" IS NULL
        AND "otherGroup"."type" IN ('${AccessGroupType.PRIMARY}', '${AccessGroupType.CUSTOM}')
    INNER JOIN "group_membership" "other"
        ON "other"."accessGroupUuid" = "otherGroup"."uuid" AND ${active('other')}
    WHERE "own"."userUuid" = :requesterUuid AND ${active('own')}
`;

/**
 * SQL condition, bound to `:requesterUuid`, that holds when the requester may
 * search all users and groups by name: admins and active members of an
 * affiliation group, the same users who may create projects and groups.
 */
export const SEARCHES_EVERYONE_SQL = `(
    EXISTS (
        SELECT 1 FROM "user" "requester"
        WHERE "requester"."uuid" = :requesterUuid AND "requester"."role" = 'ADMIN'
    )
    OR EXISTS (
        SELECT 1 FROM "group_membership" "own"
        INNER JOIN "access_group" "affiliation"
            ON "affiliation"."uuid" = "own"."accessGroupUuid"
            AND "affiliation"."deletedAt" IS NULL
            AND "affiliation"."type" = '${AccessGroupType.AFFILIATION}'
        WHERE "own"."userUuid" = :requesterUuid AND ${active('own')}
    )
)`;

/** A complete email address, the only form looked up by exact match */
export const looksLikeEmail = (search: string): boolean =>
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(search);

/**
 * One page of name matches with an exact email match as the first row of
 * the first page. The query must already exclude the exact match.
 */
export const pageAfterExactMatch = async <T extends ObjectLiteral>(
    byName: SelectQueryBuilder<T>,
    exactMatch: T | null,
    skip: number,
    take: number,
): Promise<[T[], number]> => {
    if (!exactMatch) return byName.skip(skip).take(take).getManyAndCount();
    if (skip > 0) {
        const [rows, count] = await byName
            .skip(skip - 1)
            .take(take)
            .getManyAndCount();
        return [rows, count + 1];
    }
    if (take <= 1) return [[exactMatch], (await byName.getCount()) + 1];
    const [rows, count] = await byName.take(take - 1).getManyAndCount();
    return [[exactMatch, ...rows], count + 1];
};
