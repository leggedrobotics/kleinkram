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
} from '@kleinkram/backend-common';
import { GroupMembershipEntity } from '@kleinkram/backend-common/entities/auth/group-membership.entity';
import { ProjectAccessEntity } from '@kleinkram/backend-common/entities/auth/project-access.entity';
import { ProjectEntity } from '@kleinkram/backend-common/entities/project/project.entity';
import { UserEntity } from '@kleinkram/backend-common/entities/user/user.entity';
import {
    AccessGroupConfig,
    AccessGroupRights,
    AccessGroupType,
    UserRole,
} from '@kleinkram/shared';
import { ForbiddenException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import {
    EntityManager,
    FindOptionsWhere,
    ILike,
    In,
    IsNull,
    Not,
    Repository,
} from 'typeorm';
import logger from '../logger';
import { KNOWN_USERS_SQL } from './known-users';
import { ACTIVE_GRANT, ACTIVE_MEMBERSHIP } from './membership-filters';
import { ProjectGuardService } from './project-guard.service';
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
        private readonly configService: ConfigService,
        private readonly accessGroupAuditService: AccessGroupAuditService,
        private readonly userService: UserService,
        private readonly projectGuardService: ProjectGuardService,
    ) {}

    async getAccessGroup(
        uuid: string,
        userUuid: string,
    ): Promise<AccessGroupDto> {
        const dbuser = await this.userRepository.findOneOrFail({
            where: { uuid: userUuid },
        });

        if (
            dbuser.role !== UserRole.ADMIN &&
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

        return {
            createdAt: rawAccessGroup.createdAt,
            creator: rawAccessGroup.creator
                ? userEntityToDto(rawAccessGroup.creator)
                : null,
            hidden: rawAccessGroup.hidden,
            memberships:
                rawAccessGroup.memberships?.map((membership) =>
                    groupMembershipEntityToDto(membership, includeEmail),
                ) ?? [],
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
    }

    /**
     * Whether a user who is not an admin may open the access group: its
     * active members, users who share a project with it, and everyone who may
     * list all groups (create rights, as `GET /access-groups`) for the groups
     * that list shows, i.e. those that are not hidden. The list already
     * returns their members and projects, so the detail page reveals nothing
     * more to them; member emails stay limited to the group's editors.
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

        const isListed = await this.accessGroupRepository.exists({
            where: { uuid, hidden: false },
        });
        if (isListed && (await this.projectGuardService.canCreate(user)))
            return true;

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
        if (dbuser.role === UserRole.ADMIN) {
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

    async searchAccessGroup(
        search: string,
        type: AccessGroupType | undefined,
        skip: number,
        take: number,
    ): Promise<AccessGroupsDto> {
        // we only list the access groups that are not hidden
        const where: FindOptionsWhere<AccessGroupEntity> = {
            hidden: false,
        };

        if (type !== undefined) {
            where.type = type;
        }

        if (search !== '') {
            where.name = ILike(`%${search}%`);
        }

        const [accessGroups, count] =
            await this.accessGroupRepository.findAndCount({
                where,
                skip,
                take,
                relations: {
                    memberships: {
                        user: true,
                    },

                    project_accesses: {
                        project: true,
                    },

                    creator: true,
                },
            });

        logger.debug(`Search access group with name containing '${search}'`);
        logger.debug(`Found ${count.toString()} access groups`);

        const data = accessGroups.map((accessGroup) =>
            this.toListDto(accessGroup),
        );

        return { data, count, skip, take };
    }

    /**
     * The users and groups the requester can give access to a project.
     *
     * Admins and members of an affiliation group find every group by name, as
     * in {@link searchAccessGroup}. Everyone else finds their own custom and
     * affiliation groups, and the users they already work with (see
     * {@link KNOWN_USERS_SQL}); any other user only by their exact email
     * address, which comes first in the list.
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
            // a hidden user's primary group is as hidden as the user
            .andWhere(
                `("accessGroup"."type" <> :primary OR NOT EXISTS (
                    SELECT 1 FROM "group_membership" "primaryMembership"
                    INNER JOIN "user" "primaryUser" ON "primaryUser"."uuid" = "primaryMembership"."userUuid"
                    WHERE "primaryMembership"."accessGroupUuid" = "accessGroup"."uuid"
                        AND "primaryMembership"."deletedAt" IS NULL
                        AND "primaryUser"."hidden" = true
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
        if (!(await this.userService.searchesEveryone(requester))) {
            query.andWhere(
                `(
                    ("accessGroup"."type" IN (:...ownGroupTypes) AND EXISTS (
                        SELECT 1 FROM "group_membership" "ownMembership"
                        WHERE "ownMembership"."accessGroupUuid" = "accessGroup"."uuid"
                            AND "ownMembership"."userUuid" = :requesterUuid
                            AND "ownMembership"."deletedAt" IS NULL
                            AND ("ownMembership"."expirationDate" IS NULL
                                OR "ownMembership"."expirationDate" > NOW())
                    ))
                    OR ("accessGroup"."type" = :primary AND EXISTS (
                        SELECT 1 FROM "group_membership" "primaryMembership"
                        WHERE "primaryMembership"."accessGroupUuid" = "accessGroup"."uuid"
                            AND "primaryMembership"."deletedAt" IS NULL
                            AND ("primaryMembership"."userUuid" = :requesterUuid
                                OR "primaryMembership"."userUuid" IN (${KNOWN_USERS_SQL}))
                    ))
                )`,
                {
                    ownGroupTypes: [
                        AccessGroupType.CUSTOM,
                        AccessGroupType.AFFILIATION,
                    ],
                    primary: AccessGroupType.PRIMARY,
                },
            );
        }
        if (exactGroup) {
            query.andWhere('accessGroup.uuid <> :exactGroupUuid', {
                exactGroupUuid: exactGroup.uuid,
            });
        }

        // the exact match comes first, on the first page
        const [byName, byNameCount] = await query
            .skip(exactGroup ? Math.max(skip - 1, 0) : skip)
            .take(exactGroup && skip === 0 ? Math.max(take - 1, 1) : take)
            .getManyAndCount();
        const groups =
            exactGroup && skip === 0 ? [exactGroup, ...byName] : byName;

        return {
            data: await this.toCandidateDtos(requester, groups, exactUser),
            count: byNameCount + (exactGroup ? 1 : 0),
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
            requester.uuid,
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

    private toListDto(accessGroup: AccessGroupEntity): AccessGroupDto {
        return {
            creator: accessGroup.creator
                ? userEntityToDto(accessGroup.creator)
                : null,
            memberships:
                accessGroup.memberships?.map((membership) =>
                    groupMembershipEntityToDto(membership),
                ) ?? [],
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

    async getProjectAccesses(
        projectUUID: string,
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

        return {
            data: access.map((element) => projectAccessEntityToDto(element)),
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
