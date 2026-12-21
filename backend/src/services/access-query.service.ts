import { isAdmin } from '@/endpoints/auth/key-scope';
import { AuthHeader } from '@/endpoints/auth/parameter-decorator';
import {
    groupMembershipEntityToDto,
    projectAccessEntityToDto,
    projectAccessesToProjectDtos,
    userEntityToDto,
} from '@/serialization';
import {
    AccessCandidateDto,
    AccessCandidatesDto,
    AccessGroupAuditLogsDto,
    AccessGroupDto,
    AccessGroupsDto,
    ProjectAccessListDto,
} from '@kleinkram/api-dto';
import {
    AccessGroupAuditService,
    AccessGroupEntity,
    auditCredentialOf,
    ProjectAccessViewEntity,
} from '@kleinkram/backend-common';
import { GroupMembershipEntity } from '@kleinkram/backend-common/entities/auth/group-membership.entity';
import { ProjectAccessEntity } from '@kleinkram/backend-common/entities/auth/project-access.entity';
import { ProjectEntity } from '@kleinkram/backend-common/entities/project/project.entity';
import { UserEntity } from '@kleinkram/backend-common/entities/user/user.entity';
import {
    AccessGroupConfig,
    AccessGroupRights,
    AccessGroupType,
} from '@kleinkram/shared';
import { ForbiddenException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, IsNull, Not, Repository } from 'typeorm';
import {
    KNOWN_USERS_SQL,
    pageAfterExactMatch,
    visibleGroupsSql,
} from './known-users';
import { ACTIVE_GRANT, ACTIVE_MEMBERSHIP } from './membership-filters';
import { maskEmail, UserService } from './user.service';
import { escapeLike } from './utilities';

/**
 * Prefer the live name, then a name snapshot stored by older versions
 * ('Unknown' was written when the lookup failed), then the raw UUID.
 */
const pickName = (
    resolved: string | undefined,
    snapshot: unknown,
    fallback: string,
): string =>
    resolved ??
    (typeof snapshot === 'string' && snapshot !== 'Unknown'
        ? snapshot
        : fallback);

/** Memberships that have not expired */
const countActive = (memberships?: GroupMembershipEntity[]): number =>
    memberships?.filter(
        (membership) =>
            !membership.expirationDate ||
            membership.expirationDate.getTime() > Date.now(),
    ).length ?? 0;

@Injectable()
export class AccessQueryService {
    constructor(
        @InjectRepository(UserEntity)
        private userRepository: Repository<UserEntity>,
        @InjectRepository(AccessGroupEntity)
        private accessGroupRepository: Repository<AccessGroupEntity>,
        @InjectRepository(GroupMembershipEntity)
        private groupMembershipRepository: Repository<GroupMembershipEntity>,
        @InjectRepository(ProjectEntity)
        private projectRepository: Repository<ProjectEntity>,
        @InjectRepository(ProjectAccessEntity)
        private projectAccessRepository: Repository<ProjectAccessEntity>,
        @InjectRepository(ProjectAccessViewEntity)
        private projectAccessViewRepository: Repository<ProjectAccessViewEntity>,
        private readonly configService: ConfigService,
        private readonly accessGroupAuditService: AccessGroupAuditService,
        private readonly userService: UserService,
    ) {}

    /**
     * With `leftGroup`, the requester has just removed themselves and gets the
     * group as a non-member sees it, even if they may no longer open it.
     */
    async getAccessGroup(
        uuid: string,
        userUuid: string,
        { leftGroup = false }: { leftGroup?: boolean } = {},
    ): Promise<AccessGroupDto> {
        const dbuser = await this.userRepository.findOneOrFail({
            where: { uuid: userUuid },
        });

        if (
            !leftGroup &&
            !isAdmin(dbuser) &&
            !(await this.canViewAccessGroup(uuid, dbuser))
        ) {
            throw new ForbiddenException('Access denied to this access group');
        }

        // check if the user can edit the access group (memberships[].canEditGroup)
        const includeEmail =
            (await this.groupMembershipRepository
                .createQueryBuilder('groupMembership')
                .leftJoinAndSelect('groupMembership.user', 'user')
                .leftJoinAndSelect('groupMembership.accessGroup', 'accessGroup')
                .where('accessGroup.uuid = :uuid', { uuid })
                .andWhere('groupMembership.user.uuid = :userUuid', {
                    userUuid,
                })
                .andWhere('groupMembership.canEditGroup = true')
                .andWhere(ACTIVE_MEMBERSHIP('groupMembership'))
                .getCount()) > 0;

        let accessGroupQuery = this.accessGroupRepository
            .createQueryBuilder('accessGroup')
            .withDeleted()
            // withDeleted() also lifts the soft-delete filter of the joins, so
            // they restore it: a deleted membership or grant, or a deleted
            // project's grant, must not show up
            .leftJoinAndSelect(
                'accessGroup.memberships',
                'memberships',
                'memberships.deletedAt IS NULL',
            )
            .leftJoinAndSelect('memberships.user', 'user')
            .leftJoinAndSelect(
                'accessGroup.project_accesses',
                'project_accesses',
                'project_accesses.deletedAt IS NULL',
            )
            .leftJoinAndSelect(
                'project_accesses.project',
                'project',
                'project.deletedAt IS NULL',
            )
            .leftJoinAndSelect('accessGroup.creator', 'creator')
            .where('accessGroup.uuid = :uuid', { uuid });

        // we need to explicitly select the email field
        if (includeEmail)
            accessGroupQuery = accessGroupQuery.addSelect('user.email');

        const rawAccessGroup = await accessGroupQuery.getOneOrFail();

        const dto: AccessGroupDto = {
            createdAt: rawAccessGroup.createdAt,
            creator: rawAccessGroup.creator
                ? userEntityToDto(rawAccessGroup.creator)
                : null,
            hidden: rawAccessGroup.hidden,
            memberships:
                rawAccessGroup.memberships?.map((membership) =>
                    groupMembershipEntityToDto(
                        membership,
                        includeEmail,
                        undefined,
                        false,
                        isAdmin(dbuser),
                    ),
                ) ?? [],
            memberCount: countActive(rawAccessGroup.memberships),
            name: rawAccessGroup.name,
            type: rawAccessGroup.type,
            updatedAt: rawAccessGroup.updatedAt,
            uuid: rawAccessGroup.uuid,
            projectAccesses: projectAccessesToProjectDtos(
                rawAccessGroup.project_accesses,
            ),
            emailPattern:
                rawAccessGroup.type === AccessGroupType.AFFILIATION
                    ? this.configService
                          .getOrThrow<AccessGroupConfig>('accessConfig')
                          .emails.find((emailConfig) =>
                              emailConfig.access_groups.includes(
                                  rawAccessGroup.uuid,
                              ),
                          )?.email
                    : undefined,
        };
        const [visible] = await this.toVisibleDtos(dbuser, [dto]);
        return visible;
    }

    /**
     * Whether a user who is not an admin may open the access group: users who
     * share a project with it, and everyone who finds it in
     * `GET /access-groups` (see {@link visibleGroupsSql}). Only its members
     * see who is in it, and only its editors their email addresses.
     */
    private async canViewAccessGroup(
        uuid: string,
        user: UserEntity,
    ): Promise<boolean> {
        const isMember =
            (await this.groupMembershipRepository
                .createQueryBuilder('groupMembership')
                .leftJoin('groupMembership.user', 'user')
                .leftJoin('groupMembership.accessGroup', 'accessGroup')
                .where('accessGroup.uuid = :uuid', { uuid })
                .andWhere('user.uuid = :userUuid', { userUuid: user.uuid })
                .andWhere(ACTIVE_MEMBERSHIP('groupMembership'))
                .getCount()) > 0;
        if (isMember) return true;

        const isListed = await this.accessGroupRepository
            .createQueryBuilder('accessGroup')
            .where('accessGroup.uuid = :uuid', { uuid })
            .andWhere('accessGroup.hidden = :hidden', { hidden: false })
            .andWhere(visibleGroupsSql('accessGroup'))
            .setParameter('requesterUuid', user.uuid)
            .getExists();
        if (isListed) return true;

        const sharedProjectsCount = await this.projectAccessRepository
            .createQueryBuilder('projectAccess')
            .leftJoin('projectAccess.accessGroup', 'accessGroup')
            .leftJoin('projectAccess.project', 'project')
            .leftJoin('project.project_accesses', 'allProjectAccesses')
            .leftJoin('allProjectAccesses.accessGroup', 'userAccessGroup')
            .leftJoin('userAccessGroup.memberships', 'memberships')
            .leftJoin('memberships.user', 'user')
            .where('accessGroup.uuid = :uuid', { uuid })
            .andWhere('user.uuid = :userUuid', { userUuid: user.uuid })
            // without this, an expired membership in the target group itself
            // counts as sharing one of its projects
            .andWhere(ACTIVE_MEMBERSHIP('memberships'))
            // nor does a project whose grant to either group ended
            .andWhere(ACTIVE_GRANT('projectAccess'))
            .andWhere(ACTIVE_GRANT('allProjectAccesses'))
            .getCount();
        return sharedProjectsCount > 0;
    }

    /**
     * Whether the user has at least `rights` on the project.
     *
     * Inside a transaction, pass its `manager`: the check then runs on the
     * connection the transaction already holds. Taking a second connection
     * from the pool while holding a lock can stall once the pool is full of
     * requests waiting for that lock.
     */
    async hasProjectRights(
        projectUUID: string,
        auth: AuthHeader,
        rights: AccessGroupRights = AccessGroupRights.WRITE,
        manager?: EntityManager,
    ): Promise<boolean> {
        const userRepository =
            manager?.getRepository(UserEntity) ?? this.userRepository;
        const projectRepository =
            manager?.getRepository(ProjectEntity) ?? this.projectRepository;

        const dbuser = await userRepository.findOneOrFail({
            where: { uuid: auth.user.uuid },
        });
        if (isAdmin(dbuser)) {
            return true;
        }

        return projectRepository
            .createQueryBuilder('project')
            .leftJoin(
                'project_access_view_entity',
                'projectAccesses',
                'projectAccesses.projectuuid = project.uuid',
            )
            .where('project.uuid = :uuid', { uuid: projectUUID })
            .andWhere('projectAccesses.rights >= :rights', {
                rights: rights,
            })
            .andWhere('projectAccesses.useruuid = :user_uuid', {
                // eslint-disable-next-line @typescript-eslint/naming-convention
                user_uuid: auth.user.uuid,
            })
            .getExists();
    }

    /**
     * Lists access groups by name. Admins see every group that is not
     * hidden; everyone else the groups of {@link visibleGroupsSql}.
     */
    async searchAccessGroup(
        requester: UserEntity,
        search: string,
        type: AccessGroupType | undefined,
        skip: number,
        take: number,
    ): Promise<AccessGroupsDto> {
        const query = this.accessGroupRepository
            .createQueryBuilder('accessGroup')
            .where('accessGroup.hidden = :hidden', { hidden: false })
            .setParameter('requesterUuid', requester.uuid)
            .orderBy('accessGroup.name', 'ASC')
            .addOrderBy('accessGroup.uuid', 'ASC')
            .skip(skip)
            .take(take);
        if (type !== undefined) {
            query.andWhere('accessGroup.type = :type', { type });
        }
        if (search !== '') {
            query.andWhere('accessGroup.name ILIKE :name', {
                name: `%${escapeLike(search)}%`,
            });
        }
        if (!isAdmin(requester)) {
            query.andWhere(visibleGroupsSql('accessGroup'));
        }
        const [found, count] = await query.getManyAndCount();

        const loaded =
            found.length === 0
                ? []
                : await this.accessGroupRepository.find({
                      where: { uuid: In(found.map((group) => group.uuid)) },
                      relations: {
                          memberships: { user: true },
                          project_accesses: { project: true },
                          creator: true,
                      },
                  });
        const byUuid = new Map(loaded.map((group) => [group.uuid, group]));
        const groups = found.flatMap((group) => {
            const withRelations = byUuid.get(group.uuid);
            return withRelations ? [withRelations] : [];
        });
        const callerIsAdmin = isAdmin(requester);
        if (callerIsAdmin) await this.loadMemberEmails(groups);

        return {
            data: await this.toVisibleDtos(
                requester,
                groups.map((group) =>
                    this.toListDto(group, callerIsAdmin, callerIsAdmin),
                ),
            ),
            count,
            skip,
            take,
        };
    }

    /**
     * Removes what only members may see from the groups the requester is not
     * a member of: their member list (the count stays) and the grants on
     * projects the requester cannot open. Admins see everything.
     */
    private async toVisibleDtos(
        requester: UserEntity,
        groups: AccessGroupDto[],
    ): Promise<AccessGroupDto[]> {
        if (isAdmin(requester) || groups.length === 0) {
            return groups;
        }
        const ownMemberships = await this.groupMembershipRepository
            .createQueryBuilder('membership')
            .innerJoin('membership.accessGroup', 'group')
            .select('group.uuid', 'uuid')
            .where('membership.user = :userUuid', { userUuid: requester.uuid })
            .andWhere('group.uuid IN (:...groupUuids)', {
                groupUuids: groups.map((group) => group.uuid),
            })
            .andWhere(ACTIVE_MEMBERSHIP('membership'))
            .getRawMany<{ uuid: string }>();
        const ownGroups = new Set(ownMemberships.map((row) => row.uuid));

        const projectUuids = groups.flatMap((group) =>
            ownGroups.has(group.uuid)
                ? []
                : group.projectAccesses.map((project) => project.uuid),
        );
        const readableRows =
            projectUuids.length === 0
                ? []
                : await this.projectAccessViewRepository.find({
                      where: {
                          userUuid: requester.uuid,
                          projectUuid: In(projectUuids),
                      },
                      select: { projectUuid: true },
                  });
        const readable = new Set(readableRows.map((row) => row.projectUuid));

        for (const group of groups) {
            if (ownGroups.has(group.uuid)) continue;
            group.memberships = [];
            group.projectAccesses = group.projectAccesses.filter((project) =>
                readable.has(project.uuid),
            );
        }
        return groups;
    }

    /**
     * The users and groups the requester can give access to a project.
     *
     * Admins find every group and user by name. Everyone else finds the
     * groups of {@link visibleGroupsSql} and the users they already work
     * with (see {@link KNOWN_USERS_SQL}); any other user only by their exact
     * email address, which comes first in the list.
     *
     * Only what a picker shows is returned: no member lists and no projects.
     */
    async searchAccessCandidates(
        requester: UserEntity,
        search: string,
        skip: number,
        take: number,
    ): Promise<AccessCandidatesDto> {
        search = search.trim();
        const exactUser = await this.userService.findByExactEmail(
            requester,
            search,
        );
        const exactGroup = exactUser
            ? await this.accessGroupRepository
                  .createQueryBuilder('accessGroup')
                  .innerJoin('accessGroup.memberships', 'membership')
                  .where('accessGroup.type = :primary', {
                      primary: AccessGroupType.PRIMARY,
                  })
                  .andWhere('membership.user = :userUuid', {
                      userUuid: exactUser.uuid,
                  })
                  .getOne()
            : null;

        const query = this.accessGroupRepository
            .createQueryBuilder('accessGroup')
            .where('accessGroup.hidden = :hidden', { hidden: false })
            .andWhere('accessGroup.type <> :public', {
                public: AccessGroupType.PUBLIC,
            })
            // the primary group of a hidden or disabled user is not offered
            .andWhere(
                `("accessGroup"."type" <> :primary OR NOT EXISTS (
                    SELECT 1 FROM "group_membership" "primaryMembership"
                    INNER JOIN "user" "primaryUser" ON "primaryUser"."uuid" = "primaryMembership"."userUuid"
                    WHERE "primaryMembership"."accessGroupUuid" = "accessGroup"."uuid"
                        AND "primaryMembership"."deletedAt" IS NULL
                        AND ("primaryUser"."hidden" = true OR "primaryUser"."disabledAt" IS NOT NULL)
                ))`,
                { primary: AccessGroupType.PRIMARY },
            )
            .setParameter('requesterUuid', requester.uuid)
            .orderBy('accessGroup.name', 'ASC')
            .addOrderBy('accessGroup.uuid', 'ASC');
        if (search !== '') {
            query.andWhere('accessGroup.name ILIKE :name', {
                name: `%${escapeLike(search)}%`,
            });
        }
        if (!this.userService.searchesEveryone(requester)) {
            query.andWhere(
                `(
                    ${visibleGroupsSql('accessGroup')}
                    OR ("accessGroup"."type" = :primary AND EXISTS (
                        SELECT 1 FROM "group_membership" "primaryMembership"
                        WHERE "primaryMembership"."accessGroupUuid" = "accessGroup"."uuid"
                            AND "primaryMembership"."deletedAt" IS NULL
                            AND "primaryMembership"."userUuid" IN (${KNOWN_USERS_SQL})
                    ))
                )`,
                { primary: AccessGroupType.PRIMARY },
            );
        }
        if (exactGroup) {
            query.andWhere('accessGroup.uuid <> :exactGroupUuid', {
                exactGroupUuid: exactGroup.uuid,
            });
        }

        const [groups, count] = await pageAfterExactMatch(
            query,
            exactGroup,
            skip,
            take,
        );

        return {
            data: await this.toCandidateDtos(requester, groups, exactUser),
            count,
        };
    }

    private async toCandidateDtos(
        requester: UserEntity,
        groups: AccessGroupEntity[],
        exactUser: UserEntity | null,
    ): Promise<AccessCandidateDto[]> {
        if (groups.length === 0) return [];
        const groupUuids = groups.map((group) => group.uuid);

        const counts: { uuid: string; count: string }[] =
            await this.groupMembershipRepository
                .createQueryBuilder('membership')
                .innerJoin('membership.accessGroup', 'group')
                .select('group.uuid', 'uuid')
                .addSelect('COUNT(*)', 'count')
                .where('group.uuid IN (:...groupUuids)', { groupUuids })
                .andWhere(ACTIVE_MEMBERSHIP('membership'))
                .groupBy('group.uuid')
                .getRawMany();
        const memberCounts = new Map(
            counts.map((row) => [row.uuid, Number.parseInt(row.count, 10)]),
        );

        const primaryUuids = groups
            .filter((group) => group.type === AccessGroupType.PRIMARY)
            .map((group) => group.uuid);
        const primaryMemberships =
            primaryUuids.length === 0
                ? []
                : await this.groupMembershipRepository
                      .createQueryBuilder('membership')
                      .innerJoinAndSelect('membership.user', 'user')
                      .innerJoinAndSelect('membership.accessGroup', 'group')
                      .addSelect('user.email')
                      .where('group.uuid IN (:...primaryUuids)', {
                          primaryUuids,
                      })
                      .getMany();
        const userOfGroup = new Map(
            primaryMemberships.flatMap((membership) =>
                membership.user && membership.accessGroup
                    ? [[membership.accessGroup.uuid, membership.user]]
                    : [],
            ),
        );
        const visibleEmails = await this.userService.visibleEmails(
            requester,
            [...userOfGroup.values()],
            exactUser?.uuid,
        );

        return groups.map((group) => {
            const user = userOfGroup.get(group.uuid);
            const email = user?.email ?? null;
            return {
                uuid: group.uuid,
                name: group.name,
                type: group.type,
                memberCount: memberCounts.get(group.uuid) ?? 0,
                avatarUrl: user?.avatarUrl ?? null,
                emailHint:
                    user && visibleEmails.has(user.uuid)
                        ? email
                        : maskEmail(email),
            };
        });
    }

    /**
     * Lists the access groups the user is an active member of, including
     * hidden ones such as their own primary group.
     *
     * Unlike {@link searchAccessGroup} this needs no create permission, so it
     * also works for external users. Member emails are never included; they
     * are only exposed by {@link getAccessGroup} to group editors.
     */
    async listMyAccessGroups(
        userUuid: string,
        search: string,
        type: AccessGroupType | undefined,
        skip: number,
        take: number,
    ): Promise<AccessGroupsDto> {
        let query = this.accessGroupRepository
            .createQueryBuilder('accessGroup')
            .innerJoin(
                'accessGroup.memberships',
                'ownMembership',
                `ownMembership.user = :userUuid AND ${ACTIVE_MEMBERSHIP('ownMembership')}`,
                { userUuid },
            )
            .leftJoinAndSelect('accessGroup.memberships', 'memberships')
            .leftJoinAndSelect('memberships.user', 'user')
            .leftJoinAndSelect(
                'accessGroup.project_accesses',
                'project_accesses',
            )
            .leftJoinAndSelect('project_accesses.project', 'project')
            .leftJoinAndSelect('accessGroup.creator', 'creator')
            .orderBy('accessGroup.name', 'ASC')
            .skip(skip)
            .take(take);

        if (type !== undefined) {
            query = query.andWhere('accessGroup.type = :type', { type });
        }
        if (search !== '') {
            query = query.andWhere('accessGroup.name ILIKE :search', {
                search: `%${search}%`,
            });
        }

        const [accessGroups, count] = await query.getManyAndCount();
        return {
            data: accessGroups.map((accessGroup) =>
                this.toListDto(accessGroup),
            ),
            count,
            skip,
            take,
        };
    }

    /** Admins see every email; `email` is not selected with the relation. */
    private async loadMemberEmails(groups: AccessGroupEntity[]): Promise<void> {
        const members = groups.flatMap((group) =>
            (group.memberships ?? []).flatMap((membership) =>
                membership.user ? [membership.user] : [],
            ),
        );
        if (members.length === 0) return;
        const users = await this.userRepository.find({
            where: { uuid: In(members.map((user) => user.uuid)) },
            select: { uuid: true, email: true },
        });
        const emails = new Map(users.map((user) => [user.uuid, user.email]));
        for (const member of members) member.email = emails.get(member.uuid);
    }

    private toListDto(
        accessGroup: AccessGroupEntity,
        includeEmail = false,
        includeStatus = false,
    ): AccessGroupDto {
        return {
            creator: accessGroup.creator
                ? userEntityToDto(accessGroup.creator)
                : null,
            memberships:
                accessGroup.memberships?.map((membership) =>
                    groupMembershipEntityToDto(
                        membership,
                        includeEmail,
                        undefined,
                        false,
                        includeStatus,
                    ),
                ) ?? [],
            memberCount: countActive(accessGroup.memberships),
            createdAt: accessGroup.createdAt,
            updatedAt: accessGroup.updatedAt,
            uuid: accessGroup.uuid,
            name: accessGroup.name,
            type: accessGroup.type,
            hidden: accessGroup.hidden,
            projectAccesses: projectAccessesToProjectDtos(
                accessGroup.project_accesses,
            ),
            emailPattern:
                accessGroup.type === AccessGroupType.AFFILIATION
                    ? this.configService
                          .getOrThrow<AccessGroupConfig>('accessConfig')
                          .emails.find((emailConfig) =>
                              emailConfig.access_groups.includes(
                                  accessGroup.uuid,
                              ),
                          )?.email
                    : undefined,
        };
    }

    /**
     * The grants of a project. A user's own grant carries their email address
     * when the requester may see it in full (see
     * {@link UserService.visibleEmails}); with Delete rights on the project
     * that is every user granted directly.
     */
    async getProjectAccesses(
        projectUUID: string,
        requester: UserEntity,
    ): Promise<ProjectAccessListDto> {
        const [access, count] = await this.projectAccessRepository.findAndCount(
            {
                // a soft-deleted group keeps its grants but gives no access;
                // the join leaves it out, so its grants have no group
                where: {
                    project: { uuid: projectUUID },
                    accessGroup: { uuid: Not(IsNull()) },
                },
                order: { accessGroup: { name: 'ASC' } },
                relations: {
                    project: true,

                    accessGroup: {
                        // the user, for the picture of a primary group
                        memberships: { user: true },
                    },
                },
            },
        );

        const userOfGrant = new Map(
            access.flatMap((grant) => {
                const user =
                    grant.accessGroup?.type === AccessGroupType.PRIMARY
                        ? grant.accessGroup.memberships?.[0]?.user
                        : undefined;
                return user ? [[grant.uuid, user]] : [];
            }),
        );
        const users = [...userOfGrant.values()];
        const visibleEmails = await this.userService.visibleEmails(
            requester,
            users,
        );
        const userUuids = users.map((user) => user.uuid);
        const usersWithEmail =
            userUuids.length === 0
                ? []
                : await this.userRepository
                      .createQueryBuilder('user')
                      .select(['user.uuid', 'user.email'])
                      .where('user.uuid IN (:...userUuids)', { userUuids })
                      .getMany();
        // masked like in the picker, so people with the same name stay apart
        const emails = new Map(
            usersWithEmail.map((user) => [
                user.uuid,
                visibleEmails.has(user.uuid)
                    ? (user.email ?? null)
                    : maskEmail(user.email ?? null),
            ]),
        );

        return {
            data: access.map((grant) => {
                const user = userOfGrant.get(grant.uuid);
                const dto = projectAccessEntityToDto(grant);
                dto.email = user ? (emails.get(user.uuid) ?? null) : null;
                return dto;
            }),
            count,
            take: count,
            skip: 0,
        };
    }

    /**
     * Audit log entries only persist UUIDs. Names are resolved at read time so
     * renamed users / projects show up with their current name. Name snapshots
     * written by older versions are only used as fallback (e.g. hard-deleted
     * entities), and the raw UUID as last resort.
     */
    async getAuditLogs(uuid: string): Promise<AccessGroupAuditLogsDto> {
        const [logs, count] =
            await this.accessGroupAuditService.getLogsForGroup(uuid);

        const userUuids = new Set<string>();
        const projectUuids = new Set<string>();
        for (const { details } of logs) {
            if (typeof details.userUuid === 'string') {
                userUuids.add(details.userUuid);
            }
            if (Array.isArray(details.userUuids)) {
                for (const id of details.userUuids as string[]) {
                    userUuids.add(id);
                }
            }
            if (typeof details.projectUuid === 'string') {
                projectUuids.add(details.projectUuid);
            }
        }

        const [userNames, projectNames] = await Promise.all([
            this.userService.resolveUsers([...userUuids]),
            this.resolveProjectNames([...projectUuids]),
        ]);

        return {
            data: logs.map((log) => {
                const details = { ...log.details };
                if (typeof details.userUuid === 'string') {
                    details.userName = pickName(
                        userNames[details.userUuid],
                        details.userName,
                        details.userUuid,
                    );
                }
                if (Array.isArray(details.userUuids)) {
                    const snapshots = new Map<string, unknown>(
                        Array.isArray(details.affectedUsers)
                            ? (
                                  details.affectedUsers as {
                                      uuid: string;
                                      name: unknown;
                                  }[]
                              ).map((u) => [u.uuid, u.name])
                            : [],
                    );
                    details.affectedUsers = (details.userUuids as string[]).map(
                        (id) => ({
                            uuid: id,
                            name: pickName(
                                userNames[id],
                                snapshots.get(id),
                                id,
                            ),
                        }),
                    );
                    delete details.userUuids;
                }
                if (typeof details.projectUuid === 'string') {
                    details.projectName = pickName(
                        projectNames[details.projectUuid],
                        details.projectName,
                        details.projectUuid,
                    );
                }

                return {
                    uuid: log.uuid,
                    createdAt: log.createdAt,
                    type: log.type,
                    details,
                    actor: log.actor ? userEntityToDto(log.actor) : undefined,
                    credential: auditCredentialOf(log),
                };
            }),
            count,
        };
    }

    private async resolveProjectNames(
        uuids: string[],
    ): Promise<Record<string, string>> {
        if (uuids.length === 0) return {};
        // include soft-deleted projects, the audit log outlives them
        const projects = await this.projectRepository.find({
            where: { uuid: In(uuids) },
            select: { uuid: true, name: true },
            withDeleted: true,
        });
        return Object.fromEntries(projects.map((p) => [p.uuid, p.name]));
    }
}
