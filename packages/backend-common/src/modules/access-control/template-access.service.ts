import { currentKeyScope } from '@backend-common/auth/key-scope-context';
import { AccessGroupEntity } from '@backend-common/entities/auth/access-group.entity';
import {
    AccessGroupRights,
    AccessGroupType,
    TemplateVisibility,
    UserRole,
} from '@kleinkram/shared';
import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';

/** The fields of a template that decide who may see, run and maintain it. */
export interface TemplateOwnership {
    isSystem: boolean;
    visibility: TemplateVisibility;
    ownerGroupUuid: string | null;
    ownerProjectUuid: string | null;
}

/** An owner a template can be given: exactly one of the two is set. */
export interface TemplateOwnerReference {
    groupUuid?: string | null;
    projectUuid?: string | null;
}

interface Caller {
    uuid: string;
    role?: UserRole | undefined;
}

/** A personal API key of an admin has the rights of the admin's groups only. */
const isAdmin = (user: Caller): boolean =>
    user.role === UserRole.ADMIN && currentKeyScope() === undefined;

/**
 * Groups that can own templates. The public group has no members, so nobody
 * could maintain what it owns.
 */
export const TEMPLATE_OWNER_GROUP_TYPES = [
    AccessGroupType.PRIMARY,
    AccessGroupType.AFFILIATION,
    AccessGroupType.CUSTOM,
] as const;

/**
 * SQL that is true when the user in `userExpression` (a column, `:name` or `$n`)
 * is an active member of the group in `groupColumn`. Kept in step with `project_access_view_entity`,
 * which grants rights only through unexpired memberships.
 */
const isMemberSql = (groupColumn: string, userExpression: string): string =>
    `EXISTS (SELECT 1 FROM "group_membership" "tplMembership" ` +
    `INNER JOIN "access_group" "tplGroup" ON "tplGroup"."uuid" = "tplMembership"."accessGroupUuid" AND "tplGroup"."deletedAt" IS NULL ` +
    `WHERE "tplMembership"."accessGroupUuid" = ${groupColumn} ` +
    `AND "tplMembership"."userUuid" = ${userExpression} ` +
    `AND "tplMembership"."deletedAt" IS NULL ` +
    `AND ("tplMembership"."expirationDate" IS NULL OR "tplMembership"."expirationDate" > NOW()))`;

/**
 * SQL that is true when the user in `userExpression` holds at least `rights` on
 * the live project in `projectColumn`. A deleted project's templates have
 * nobody left to maintain them but admins.
 */
const hasProjectRightsSql = (
    projectColumn: string,
    userExpression: string,
    rights: AccessGroupRights,
): string =>
    `EXISTS (SELECT 1 FROM "project_access_view_entity" "tplAccess" ` +
    `INNER JOIN "project" "tplProject" ON "tplProject"."uuid" = "tplAccess"."projectuuid" AND "tplProject"."deletedAt" IS NULL ` +
    `WHERE "tplAccess"."projectuuid" = ${projectColumn} ` +
    `AND "tplAccess"."useruuid" = ${userExpression} ` +
    `AND "tplAccess"."rights" >= '${String(rights)}')`;

/**
 * Condition for a query on `action_template` (aliased `alias`) that keeps
 * the templates user `:<userParameter>` may see and run. Admins skip it.
 */
export const usableTemplatesSql = (
    alias: string,
    userParameter: string,
): string =>
    `("${alias}"."isSystem" = true OR "${alias}"."visibility" = '${TemplateVisibility.EVERYONE}' ` +
    `OR ${isMemberSql(`"${alias}"."ownerGroupUuid"`, `:${userParameter}`)} ` +
    `OR ${hasProjectRightsSql(`"${alias}"."ownerProjectUuid"`, `:${userParameter}`, AccessGroupRights.READ)})`;

/**
 * Condition for a query on `action_template` (aliased `alias`) that is true
 * for the templates user `:<userParameter>` maintains. Admins skip it.
 */
export const maintainedTemplatesSql = (
    alias: string,
    userParameter: string,
): string =>
    `("${alias}"."isSystem" = false AND (` +
    `${isMemberSql(`"${alias}"."ownerGroupUuid"`, `:${userParameter}`)} ` +
    `OR ${hasProjectRightsSql(`"${alias}"."ownerProjectUuid"`, `:${userParameter}`, AccessGroupRights.WRITE)}))`;

/**
 * Who may see, run and maintain action templates.
 *
 * - Everyone sees and runs a template with visibility `EVERYONE`; one with
 *   visibility `OWNER` is for users with any access to the owning project
 *   or members of the owning group.
 * - Users with Write on the owning project, or members of the owning group,
 *   maintain it.
 * - Admins do everything; system templates are run by everyone and
 *   maintained by nobody through the API.
 */
@Injectable()
export class TemplateAccessService {
    constructor(@InjectDataSource() private dataSource: DataSource) {}

    /**
     * Every check takes an optional `manager`, so a caller inside a
     * transaction runs it on the transaction's connection.
     */
    async canUse(
        user: Caller,
        template: TemplateOwnership,
        manager: EntityManager = this.dataSource.manager,
    ): Promise<boolean> {
        if (isAdmin(user)) return true;
        if (template.isSystem) return true;
        if (template.visibility === TemplateVisibility.EVERYONE) return true;
        return this.holds(
            user,
            {
                groupUuid: template.ownerGroupUuid,
                projectUuid: template.ownerProjectUuid,
            },
            AccessGroupRights.READ,
            manager,
        );
    }

    async canMaintain(
        user: Caller,
        template: TemplateOwnership,
        manager: EntityManager = this.dataSource.manager,
    ): Promise<boolean> {
        if (template.isSystem) return false;
        if (isAdmin(user)) return true;
        return this.isMaintainerOf(
            user,
            {
                groupUuid: template.ownerGroupUuid,
                projectUuid: template.ownerProjectUuid,
            },
            manager,
        );
    }

    /**
     * Whether `user` would maintain a template owned by `owner`: an active
     * member of the group, or Write on the project. Admins too.
     */
    async isMaintainerOf(
        user: Caller,
        owner: TemplateOwnerReference,
        manager: EntityManager = this.dataSource.manager,
    ): Promise<boolean> {
        if (isAdmin(user)) return true;
        return this.holds(user, owner, AccessGroupRights.WRITE, manager);
    }

    /** The primary group of `userUuid`: the owner of a personal template. */
    async primaryGroupOf(
        userUuid: string,
        manager: EntityManager = this.dataSource.manager,
    ): Promise<AccessGroupEntity | null> {
        return manager
            .getRepository(AccessGroupEntity)
            .createQueryBuilder('group')
            .innerJoin('group.memberships', 'membership')
            .where('group.type = :type', { type: AccessGroupType.PRIMARY })
            .andWhere('membership.userUuid = :userUuid', { userUuid })
            .getOne();
    }

    /**
     * Membership of the group counts at any rights level; on a project the
     * user needs `projectRights`.
     */
    private async holds(
        user: Caller,
        owner: TemplateOwnerReference,
        projectRights: AccessGroupRights,
        manager: EntityManager,
    ): Promise<boolean> {
        if (owner.groupUuid) {
            const rows: unknown[] = await manager.query(
                `SELECT 1 WHERE ${isMemberSql('$1', '$2')}`,
                [owner.groupUuid, user.uuid],
            );
            return rows.length > 0;
        }
        if (owner.projectUuid) {
            const rows: unknown[] = await manager.query(
                `SELECT 1 WHERE ${hasProjectRightsSql('$1', '$2', projectRights)}`,
                [owner.projectUuid, user.uuid],
            );
            return rows.length > 0;
        }
        return false;
    }
}
