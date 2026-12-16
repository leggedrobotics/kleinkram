import { AccessGroupRights, AccessGroupType } from '@kleinkram/shared';
import type { ObjectLiteral, SelectQueryBuilder } from 'typeorm';

const active = (alias: string): string =>
    `"${alias}"."deletedAt" IS NULL AND ("${alias}"."expirationDate" IS NULL OR "${alias}"."expirationDate" > NOW())`;

/**
 * SQL subquery (one `userUuid` column) of the users a requester already works
 * with, bound to the `:requesterUuid` parameter:
 *
 * - the members of the custom and affiliation groups the requester is in;
 * - the users with their own grant on a project the requester also has a
 *   grant on. Deleting a project keeps its grants, so deleted projects are
 *   skipped.
 *
 * A group's grant connects nobody to its members: only members of a group see
 * who is in it, so a search must not list them either.
 * Name searches by anyone but an admin only list users from this set, so
 * nobody can browse the instance's user list; colleagues of the same
 * affiliation group are part of it.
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
        AND "otherGroup"."type" = '${AccessGroupType.PRIMARY}'
    INNER JOIN "group_membership" "other"
        ON "other"."accessGroupUuid" = "otherGroup"."uuid" AND ${active('other')}
    WHERE "own"."userUuid" = :requesterUuid AND ${active('own')}
`;

/**
 * SQL condition, bound to `:requesterUuid`, on the projects where the
 * requester has Delete rights: `"<grant>"."projectUuid" IN (…)`. The view
 * still lists the grants of deleted projects.
 */
const MANAGED_PROJECTS_SQL = `
    SELECT "managed"."projectuuid"
    FROM "project_access_view_entity" "managed"
    INNER JOIN "project" "managedProject"
        ON "managedProject"."uuid" = "managed"."projectuuid"
        AND "managedProject"."deletedAt" IS NULL
    WHERE "managed"."useruuid" = :requesterUuid
        AND "managed"."rights" >= '${AccessGroupRights.DELETE.toString()}'
`;

/**
 * SQL condition on the access group `alias`, bound to `:requesterUuid`, for
 * the groups a requester who is not an admin can see in lists and pickers:
 * affiliation groups, the groups they are an active member of, and the groups
 * with access to a project they have Delete rights on.
 */
export const visibleGroupsSql = (alias: string): string => `(
    "${alias}"."type" = '${AccessGroupType.AFFILIATION}'
    OR EXISTS (
        SELECT 1 FROM "group_membership" "ownVisible"
        WHERE "ownVisible"."accessGroupUuid" = "${alias}"."uuid"
            AND "ownVisible"."userUuid" = :requesterUuid
            AND ${active('ownVisible')}
    )
    OR EXISTS (
        SELECT 1 FROM "project_access" "managedGrant"
        WHERE "managedGrant"."accessGroupUuid" = "${alias}"."uuid"
            AND ${active('managedGrant')}
            AND "managedGrant"."projectUuid" IN (${MANAGED_PROJECTS_SQL})
    )
)`;

/**
 * SQL subquery (one `userUuid` column), bound to `:requesterUuid`, of the
 * users whose access the requester manages: the members of custom groups the
 * requester may edit, and the users with their own grant on a project the
 * requester has Delete rights on. Whoever controls access needs to know who
 * holds it, so these users' email addresses are shown in full.
 */
export const MANAGED_USERS_SQL = `
    SELECT "member"."userUuid"
    FROM "group_membership" "editor"
    INNER JOIN "access_group" "editedGroup"
        ON "editedGroup"."uuid" = "editor"."accessGroupUuid"
        AND "editedGroup"."deletedAt" IS NULL
        AND "editedGroup"."type" = '${AccessGroupType.CUSTOM}'
    INNER JOIN "group_membership" "member"
        ON "member"."accessGroupUuid" = "editedGroup"."uuid" AND ${active('member')}
    WHERE "editor"."userUuid" = :requesterUuid
        AND "editor"."canEditGroup" = true
        AND ${active('editor')}
    UNION
    SELECT "member"."userUuid"
    FROM "project_access" "directGrant"
    INNER JOIN "access_group" "primaryGroup"
        ON "primaryGroup"."uuid" = "directGrant"."accessGroupUuid"
        AND "primaryGroup"."deletedAt" IS NULL
        AND "primaryGroup"."type" = '${AccessGroupType.PRIMARY}'
    INNER JOIN "group_membership" "member"
        ON "member"."accessGroupUuid" = "primaryGroup"."uuid" AND "member"."deletedAt" IS NULL
    WHERE ${active('directGrant')}
        AND "directGrant"."projectUuid" IN (${MANAGED_PROJECTS_SQL})
`;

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
    if (take === 0) {
        return [[], (await byName.getCount()) + (exactMatch ? 1 : 0)];
    }
    if (!exactMatch) return byName.skip(skip).take(take).getManyAndCount();
    if (skip > 0) {
        const [rows, count] = await byName
            .skip(skip - 1)
            .take(take)
            .getManyAndCount();
        return [rows, count + 1];
    }
    if (take === 1) return [[exactMatch], (await byName.getCount()) + 1];
    const [rows, count] = await byName.take(take - 1).getManyAndCount();
    return [[exactMatch, ...rows], count + 1];
};
