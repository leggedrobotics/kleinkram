import { AuthHeader } from '@/endpoints/auth/parameter-decorator';
import {
    groupMembershipEntityToDto,
    projectEntityToDto,
} from '@/serialization';
import {
    GroupMembershipDto,
    ProjectAccessDto,
    ProjectAccessListDto,
    ProjectDto,
} from '@kleinkram/api-dto';
import {
    AccessGroupAuditService,
    AccessGroupEntity,
} from '@kleinkram/backend-common';
import { GroupMembershipEntity } from '@kleinkram/backend-common/entities/auth/group-membership.entity';
import { MissionAccessEntity } from '@kleinkram/backend-common/entities/auth/mission-access.entity';
import { ProjectAccessEntity } from '@kleinkram/backend-common/entities/auth/project-access.entity';
import { ProjectEntity } from '@kleinkram/backend-common/entities/project/project.entity';
import { UserEntity } from '@kleinkram/backend-common/entities/user/user.entity';
import {
    AccessGroupEventType,
    AccessGroupRights,
    AccessGroupType,
    ProjectEventType,
    PUBLIC_ACCESS_GROUP,
} from '@kleinkram/shared';
import {
    BadRequestException,
    ConflictException,
    ForbiddenException,
    Injectable,
    NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Not, QueryFailedError, Repository } from 'typeorm';
import { AccessQueryService } from './access-query.service';
import { notExpired } from './membership-filters';
import { ownerGrant } from './owner-grant';
import { ProjectAuditService } from './project-audit.service';
import { ProjectGuardService } from './project-guard.service';
import {
    assertGrantableAccessRights,
    assertNotPublicAccessGroup,
    assertValidPublicAccessRights,
    isPublicAccessGroup,
    PUBLIC_ACCESS_MANAGE_RIGHTS,
} from './public-access';

const accessGroupNameTaken = (name: string): ConflictException =>
    new ConflictException(`A group named "${name}" already exists`);

/** Rolls back a group deletion that has to start over, see `deleteAccessGroup`. */
class RetryAccessGroupDeletion extends Error {}

const visibility = (isPublic: boolean): string =>
    isPublic ? 'public' : 'restricted';

/** Whether a project access entry's end date has passed. */
const hasEnded = (access: ProjectAccessEntity): boolean =>
    !!access.expirationDate && access.expirationDate.getTime() <= Date.now();

@Injectable()
export class AccessModificationService {
    constructor(
        @InjectRepository(UserEntity)
        private userRepository: Repository<UserEntity>,
        @InjectRepository(AccessGroupEntity)
        private accessGroupRepository: Repository<AccessGroupEntity>,
        @InjectRepository(ProjectEntity)
        private projectRepository: Repository<ProjectEntity>,
        private readonly entityManager: EntityManager,
        private readonly accessGroupAuditService: AccessGroupAuditService,
        private readonly accessQueryService: AccessQueryService,
        private readonly projectGuardService: ProjectGuardService,
        private readonly projectAudit: ProjectAuditService,
    ) {}

    async createAccessGroup(
        name: string,
        auth: AuthHeader,
    ): Promise<AccessGroupEntity> {
        const user = await this.userRepository.findOneOrFail({
            where: { uuid: auth.user.uuid },
        });

        // group names are unique among all groups, personal and affiliation
        // groups included (`unique_access_group_name`)
        if (await this.accessGroupRepository.exists({ where: { name } })) {
            throw accessGroupNameTaken(name);
        }

        const newGroup = this.accessGroupRepository.create({
            name,
            type: AccessGroupType.CUSTOM,
            memberships: [
                {
                    user: { uuid: user.uuid },
                    canEditGroup: true, // the creator can always edit the group
                },
            ],
            creator: user,
        });

        let savedGroup: AccessGroupEntity;
        try {
            savedGroup = await this.accessGroupRepository.save(newGroup);
        } catch (error) {
            // a concurrent request took the name after the check above
            if (
                error instanceof QueryFailedError &&
                // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
                error.driverError?.code === '23505'
            ) {
                throw accessGroupNameTaken(name);
            }
            throw error;
        }

        void this.accessGroupAuditService.log(
            savedGroup.uuid,
            AccessGroupEventType.CREATE_GROUP,
            { name },
            auth.user,
        );

        return savedGroup;
    }

    async addUserToProject(
        projectUUID: string,
        userUUID: string,
        rights: AccessGroupRights,
        auth: AuthHeader,
    ): Promise<ProjectEntity> {
        assertGrantableAccessRights(rights);

        const dbuser = await this.userRepository.findOneOrFail({
            where: { uuid: userUUID },
            relations: {
                memberships: {
                    accessGroup: true,
                },
            },
        });

        if (dbuser.memberships === undefined)
            throw new Error('User has no memberships');

        // take the group out of the membership: project access points to
        // the access group, not to the user's membership in it
        const personalAccessGroup = dbuser.memberships.find(
            (membership) =>
                membership.accessGroup?.type === AccessGroupType.PRIMARY,
        )?.accessGroup;

        if (personalAccessGroup === undefined)
            throw new Error('User has no personal access group');

        await this.entityManager.transaction(async (transaction) => {
            const project = await this.lockProjectForAccessChange(
                transaction,
                projectUUID,
            );

            const existingAccess = await transaction.findOne(
                ProjectAccessEntity,
                {
                    where: {
                        project: { uuid: projectUUID },
                        accessGroup: { uuid: personalAccessGroup.uuid },
                    },
                },
            );

            await this.assertCanChangeProjectRights(
                transaction,
                projectUUID,
                auth,
                personalAccessGroup.uuid,
                rights,
                // an ended entry gives no rights, so it is like a new one
                existingAccess && !hasEnded(existingAccess)
                    ? existingAccess.rights
                    : undefined,
            );

            if (existingAccess) {
                existingAccess.rights = rights;
                // a grant that already ended starts over without an end
                if (hasEnded(existingAccess))
                    existingAccess.expirationDate = null;
                await transaction.save(existingAccess);
            } else {
                await transaction.save(
                    transaction.create(ProjectAccessEntity, {
                        rights,
                        accessGroup: personalAccessGroup,
                        project,
                    }),
                );
            }

            // lowering your own entry could leave no one with DELETE
            await this.checkProjectAccessModificationPostConditions(
                transaction,
                projectUUID,
            );
        });

        return this.projectRepository.findOneOrFail({
            where: { uuid: projectUUID },
            relations: {
                project_accesses: {
                    accessGroup: true,
                },
            },
        });
    }

    /**
     * Adds several users to an access group in one transaction: if one of
     * them does not exist or is already a member (an expired membership
     * counts), none is added.
     */
    async addUsersToAccessGroup(
        accessGroupUUID: string,
        userUuids: string[],
        canEditGroup = false,
        expireDate?: Date | 'never',
        auth?: AuthHeader,
    ): Promise<AccessGroupEntity> {
        assertNotPublicAccessGroup(accessGroupUUID);

        // PostgreSQL compares uuids case-insensitively, the checks below
        // compare strings and counts
        const uuids = userUuids.map((uuid) => uuid.toLowerCase());
        if (uuids.length === 0) {
            throw new BadRequestException('No users to add');
        }
        if (new Set(uuids).size !== uuids.length) {
            throw new BadRequestException('Each user may only appear once');
        }

        const result = await this.entityManager.transaction(
            async (transaction) => {
                // locks the group, so two requests adding the same user
                // cannot both pass the membership check below
                await transaction.findOneOrFail(AccessGroupEntity, {
                    where: { uuid: accessGroupUUID },
                    lock: { mode: 'pessimistic_write' },
                });

                const users = await transaction.find(UserEntity, {
                    where: { uuid: In(uuids) },
                    select: { uuid: true },
                });
                if (users.length !== uuids.length) {
                    const missing = uuids.length - users.length;
                    throw new NotFoundException(
                        uuids.length === 1
                            ? 'User not found'
                            : `${missing.toString()} of the ${uuids.length.toString()} users were not found. No user was added.`,
                    );
                }

                const alreadyMembers = await transaction.count(
                    GroupMembershipEntity,
                    {
                        where: {
                            accessGroup: { uuid: accessGroupUUID },
                            user: { uuid: In(uuids) },
                        },
                    },
                );
                if (alreadyMembers > 0) {
                    throw new ConflictException(
                        uuids.length === 1
                            ? 'User is already a member of this access group'
                            : `${alreadyMembers.toString()} of the ${uuids.length.toString()} users are already members of this access group. No user was added.`,
                    );
                }

                await transaction.insert(
                    GroupMembershipEntity,
                    uuids.map((uuid) => ({
                        accessGroup: { uuid: accessGroupUUID },
                        user: { uuid },
                        canEditGroup,
                        ...(expireDate === undefined || expireDate === 'never'
                            ? {}
                            : { expirationDate: expireDate }),
                    })),
                );

                return await transaction.findOneOrFail(AccessGroupEntity, {
                    where: { uuid: accessGroupUUID },
                    relations: {
                        memberships: {
                            user: true,
                        },
                    },
                });
            },
        );

        for (const userUuid of uuids) {
            void this.accessGroupAuditService.log(
                accessGroupUUID,
                AccessGroupEventType.ADD_USER,
                { userUuid, canEditGroup, expireDate },
                auth?.user as unknown as UserEntity,
            );
        }

        return result;
    }

    async removeUsersFromAccessGroup(
        accessGroupUUID: string,
        userUuids: string[],
        auth?: AuthHeader,
    ): Promise<AccessGroupEntity> {
        assertNotPublicAccessGroup(accessGroupUUID);

        if (userUuids.length === 0) {
            return this.accessGroupRepository.findOneOrFail({
                where: { uuid: accessGroupUUID },
                relations: {
                    memberships: {
                        user: true,
                    },
                },
            });
        }
        const result = await this.entityManager.transaction(
            async (transactionalEntityManager) => {
                await this.lockGroupForMembershipChange(
                    transactionalEntityManager,
                    accessGroupUUID,
                );

                const usersWithEditRights =
                    await transactionalEntityManager.count(
                        GroupMembershipEntity,
                        {
                            where: {
                                accessGroup: { uuid: accessGroupUUID },
                                user: { uuid: Not(In(userUuids)) },
                                canEditGroup: true,
                                expirationDate: notExpired(),
                            },
                        },
                    );

                if (usersWithEditRights === 0) {
                    throw new ConflictException(
                        'Cannot remove the last user with edit rights',
                    );
                }

                await transactionalEntityManager.delete(GroupMembershipEntity, {
                    accessGroup: { uuid: accessGroupUUID },
                    user: { uuid: In(userUuids) },
                });

                return transactionalEntityManager.findOneOrFail(
                    AccessGroupEntity,
                    {
                        where: { uuid: accessGroupUUID },
                        relations: {
                            memberships: {
                                user: true,
                            },
                        },
                    },
                );
            },
        );

        void this.accessGroupAuditService.log(
            accessGroupUUID,
            AccessGroupEventType.REMOVE_USER,
            { userUuids },
            auth?.user as unknown as UserEntity,
        );

        return result;
    }

    /**
     * Adds an access group to several projects in one transaction: if one of
     * them is rejected, the group is added to none.
     *
     * The caller needs WRITE rights on every project, the same check
     * `@CanWriteProject()` runs for a single one (the route cannot use that
     * guard, it reads one uuid from the request). A project the caller cannot
     * write to and one that does not exist get the same answer.
     *
     * Rights are never lowered: where the group already has the given rights
     * or higher ones, the entry stays as it is.
     */
    async addAccessGroupToProjects(
        accessGroupUUID: string,
        projects: {
            projectUuid: string;
            rights: AccessGroupRights;
            expirationDate?: Date | null;
        }[],
        auth: AuthHeader,
    ): Promise<ProjectDto[]> {
        // PostgreSQL compares uuids case-insensitively, the checks below
        // compare strings
        const entries = projects.map(
            ({ projectUuid, rights, expirationDate }) => ({
                projectUuid: projectUuid.toLowerCase(),
                rights,
                expirationDate: expirationDate ?? null,
            }),
        );
        const projectUuids = entries.map((entry) => entry.projectUuid);
        if (entries.length === 0) {
            throw new BadRequestException('No projects to add');
        }
        if (new Set(projectUuids).size !== projectUuids.length) {
            throw new BadRequestException('Each project may only appear once');
        }

        for (const projectUuid of projectUuids) {
            const canWrite = await this.projectGuardService.canAccessProject(
                auth.user,
                projectUuid,
                AccessGroupRights.WRITE,
            );
            // the message a guard answers with
            if (!canWrite) throw new ForbiddenException('Forbidden resource');
        }

        const now = Date.now();
        for (const { rights, expirationDate } of entries) {
            assertGrantableAccessRights(rights);
            assertValidPublicAccessRights(accessGroupUUID, rights);
            if (expirationDate === null) continue;
            if (isPublicAccessGroup(accessGroupUUID)) {
                throw new BadRequestException(
                    'Public access cannot have an end date',
                );
            }
            if (expirationDate.getTime() <= now) {
                throw new BadRequestException(
                    'The end of access must be in the future',
                );
            }
        }

        const accessGroup = await this.accessGroupRepository.findOneOrFail({
            where: { uuid: accessGroupUUID },
        });

        const events = await this.entityManager.transaction(
            async (transaction) => {
                const changes: {
                    event: AccessGroupEventType;
                    projectUuid: string;
                    rights: AccessGroupRights;
                    expirationDate: Date | null;
                }[] = [];

                // lock all projects in one fixed order first, so two requests
                // with overlapping lists cannot deadlock
                await transaction
                    .createQueryBuilder(ProjectEntity, 'project')
                    .where('project.uuid IN (:...projectUuids)', {
                        projectUuids,
                    })
                    .orderBy('project.uuid', 'ASC')
                    .setLock('pessimistic_write')
                    .getMany();

                for (const entry of entries) {
                    const event = await this.grantProjectAccess(
                        transaction,
                        entry.projectUuid,
                        accessGroup,
                        entry.rights,
                        entry.expirationDate,
                        auth,
                    );
                    if (event !== undefined) changes.push({ event, ...entry });
                    if (
                        event === AccessGroupEventType.ADD_PROJECT &&
                        isPublicAccessGroup(accessGroup.uuid)
                    ) {
                        await this.recordVisibilityChange(
                            transaction,
                            entry.projectUuid,
                            false,
                            auth.user,
                        );
                    }
                }
                return changes;
            },
        );

        for (const { event, projectUuid, rights, expirationDate } of events) {
            void this.accessGroupAuditService.log(
                accessGroup.uuid,
                event,
                { projectUuid, rights, expirationDate },
                auth.user,
            );
        }

        const fullProjects = await this.projectRepository.find({
            where: { uuid: In(projectUuids) },
            relations: {
                project_accesses: {
                    accessGroup: true,
                },
            },
        });
        const byUuid = new Map(
            fullProjects.map((project) => [project.uuid, project]),
        );
        return projectUuids.flatMap((uuid) => {
            const project = byUuid.get(uuid);
            return project ? [projectEntityToDto(project)] : [];
        });
    }

    /**
     * Gives `accessGroup` the given rights on a project until
     * `expirationDate` (null: no end), inside the caller's transaction. An
     * entry with the same or higher rights stays as it is, end included; an
     * entry that is raised takes the new end, as the grant asked for it.
     *
     * @returns what changed, `undefined` if nothing did
     */
    private async grantProjectAccess(
        transaction: EntityManager,
        projectUUID: string,
        accessGroup: AccessGroupEntity,
        rights: AccessGroupRights,
        expirationDate: Date | null,
        auth: AuthHeader,
    ): Promise<AccessGroupEventType | undefined> {
        const project = await this.lockProjectForAccessChange(
            transaction,
            projectUUID,
        );

        const existingAccess = await transaction.findOne(ProjectAccessEntity, {
            where: {
                project: { uuid: projectUUID },
                accessGroup: { uuid: accessGroup.uuid },
            },
        });

        // this never lowers rights: an existing entry with higher rights
        // stays as it is, so only the new rights need to be covered
        await this.assertCanChangeProjectRights(
            transaction,
            projectUUID,
            auth,
            accessGroup.uuid,
            rights,
        );

        if (existingAccess && hasEnded(existingAccess)) {
            // a grant that already ended gives nothing: replace it
            existingAccess.rights = rights;
            existingAccess.expirationDate = expirationDate;
            await transaction.save(existingAccess);
            return AccessGroupEventType.ADD_PROJECT;
        }

        if (existingAccess) {
            if (existingAccess.rights >= rights) return undefined;
            existingAccess.rights = rights;
            existingAccess.expirationDate = expirationDate;
            await transaction.save(existingAccess);
            return AccessGroupEventType.UPDATE_PROJECT_ACCESS;
        }

        await transaction.save(
            transaction.create(ProjectAccessEntity, {
                rights,
                accessGroup,
                project,
                expirationDate,
            }),
        );
        return AccessGroupEventType.ADD_PROJECT;
    }

    async removeAccessGroupFromProject(
        projectUUID: string,
        accessGroupUUID: string,
        auth: AuthHeader,
    ): Promise<void> {
        await this.entityManager.transaction(async (transaction) => {
            await this.lockProjectForAccessChange(transaction, projectUUID);

            // the route guard checked this before the lock; check again
            // under it, so two owners can't remove each other at once
            const canDelete = await this.accessQueryService.hasProjectRights(
                projectUUID,
                auth,
                AccessGroupRights.DELETE,
                transaction,
            );
            if (!canDelete) {
                throw new ForbiddenException(
                    'You need delete rights on the project to remove an access group from it',
                );
            }

            const removed = await transaction.delete(ProjectAccessEntity, {
                project: { uuid: projectUUID },
                accessGroup: { uuid: accessGroupUUID },
            });

            await this.checkProjectAccessModificationPostConditions(
                transaction,
                projectUUID,
            );

            if (isPublicAccessGroup(accessGroupUUID) && removed.affected) {
                await this.recordVisibilityChange(
                    transaction,
                    projectUUID,
                    true,
                    auth.user,
                );
            }
        });

        void this.accessGroupAuditService.log(
            accessGroupUUID,
            AccessGroupEventType.REMOVE_PROJECT,
            { projectUuid: projectUUID },
            auth.user,
        );
    }

    async deleteAccessGroup(uuid: string, auth: AuthHeader): Promise<void> {
        assertNotPublicAccessGroup(uuid);

        // A grant added meanwhile for a project not locked yet makes the
        // attempt start over with that project included (see below).
        for (let attempt = 0; attempt < 3; attempt++) {
            const projectUuids = await this.projectsWithGrantsOf(
                this.entityManager,
                uuid,
            );
            try {
                await this.entityManager.transaction((transaction) =>
                    this.deleteAccessGroupLocked(
                        transaction,
                        uuid,
                        projectUuids,
                        auth,
                    ),
                );
                return;
            } catch (error) {
                if (!(error instanceof RetryAccessGroupDeletion)) throw error;
            }
        }
        throw new ConflictException(
            'The access of this group keeps changing, try again',
        );
    }

    /** The projects a group has a grant on, sorted (the lock order). */
    private async projectsWithGrantsOf(
        manager: EntityManager,
        groupUuid: string,
    ): Promise<string[]> {
        const grants = await manager.find(ProjectAccessEntity, {
            where: { accessGroup: { uuid: groupUuid } },
            relations: { project: true },
        });
        // a grant on a deleted project loads its project as null: it is
        // removed with the group, but there is nothing to lock or check
        const uuids = grants
            .map((grant) => grant.project?.uuid)
            .filter((projectUuid): projectUuid is string => !!projectUuid);
        // `toSorted` isn't available in this target; the array is new
        // eslint-disable-next-line unicorn/no-array-sort
        return [...new Set(uuids)].sort();
    }

    /**
     * Deletes the group and its access, with the given projects locked.
     *
     * Locks are taken in the same order as `updateProjectAccess` does: the
     * project first, then the group (adding a grant takes a key share lock
     * on its group). The exclusive lock on the group keeps grants from being
     * added while it is deleted; grants committed before it are read again
     * afterwards. If one is on a project that isn't locked, locking it now
     * would invert the order and could deadlock, so the transaction is
     * rolled back and the caller starts over with that project.
     *
     * @throws RetryAccessGroupDeletion if the caller has to start over
     */
    private async deleteAccessGroupLocked(
        transaction: EntityManager,
        uuid: string,
        projectUuids: string[],
        auth: AuthHeader,
    ): Promise<void> {
        for (const projectUuid of projectUuids) {
            await this.lockProjectForAccessChange(transaction, projectUuid);
        }
        const accessGroup = await transaction.findOneOrFail(AccessGroupEntity, {
            where: { uuid },
            lock: { mode: 'pessimistic_write' },
        });
        const current = await this.projectsWithGrantsOf(transaction, uuid);
        if (
            current.some((projectUuid) => !projectUuids.includes(projectUuid))
        ) {
            throw new RetryAccessGroupDeletion();
        }

        const deletedGroup = await this.describeDeletedGroup(transaction, uuid);

        await transaction.delete(ProjectAccessEntity, {
            accessGroup: { uuid },
        });
        await transaction.delete(MissionAccessEntity, {
            accessGroup: { uuid },
        });

        // Every project keeps at least one group with delete rights,
        // otherwise only an administrator could manage it again.
        for (const projectUuid of current) {
            const remaining = await transaction.count(ProjectAccessEntity, {
                where: {
                    ...ownerGrant,
                    project: { uuid: projectUuid },
                },
            });
            if (remaining === 0) {
                const project = await transaction.findOneOrFail(ProjectEntity, {
                    where: { uuid: projectUuid },
                    select: { name: true },
                });
                throw new ConflictException(
                    `"${accessGroup.name}" is the only group with delete rights that do not end on project "${project.name}". Give another group delete rights without an end date first.`,
                );
            }
        }

        await this.accessGroupAuditService.logWith(
            transaction,
            accessGroup,
            AccessGroupEventType.DELETE_GROUP,
            deletedGroup,
            auth.user,
        );
        await transaction.remove(accessGroup);
    }

    /** What a group had when it is deleted, for its audit log. */
    private async describeDeletedGroup(
        transaction: EntityManager,
        uuid: string,
    ): Promise<Record<string, unknown>> {
        // `withDeleted`: grants on soft-deleted projects and missions are
        // deleted with the group too
        const projects = await transaction.find(ProjectAccessEntity, {
            where: { accessGroup: { uuid } },
            relations: { project: true },
            withDeleted: true,
        });
        const missions = await transaction.find(MissionAccessEntity, {
            where: { accessGroup: { uuid } },
            relations: { mission: true },
            withDeleted: true,
        });
        const memberCount = await transaction.count(GroupMembershipEntity, {
            where: { accessGroup: { uuid } },
        });
        return {
            projects: projects
                .filter((grant) => grant.project)
                .map((grant) => ({
                    projectUuid: grant.project?.uuid,
                    rights: grant.rights,
                })),
            missions: missions
                .filter((grant) => grant.mission)
                .map((grant) => ({
                    missionUuid: grant.mission?.uuid,
                    rights: grant.rights,
                })),
            memberCount,
        };
    }

    private async isPublic(
        transaction: EntityManager,
        projectUuid: string,
    ): Promise<boolean> {
        return transaction.exists(ProjectAccessEntity, {
            where: {
                project: { uuid: projectUuid },
                accessGroup: { uuid: PUBLIC_ACCESS_GROUP.uuid },
            },
        });
    }

    /** Records that the project became public, or restricted again. */
    private async recordVisibilityChange(
        transaction: EntityManager,
        projectUuid: string,
        wasPublic: boolean,
        actor: UserEntity,
    ): Promise<void> {
        const project = await transaction.findOneByOrFail(ProjectEntity, {
            uuid: projectUuid,
        });
        await this.projectAudit.record(transaction, {
            type: ProjectEventType.PROJECT_VISIBILITY_CHANGED,
            project,
            actor,
            details: {
                visibility: {
                    before: visibility(wasPublic),
                    after: visibility(!wasPublic),
                },
            },
        });
    }

    private async uncheckedProjectAccessTransactionalUpdate(
        transaction: EntityManager,
        projectUuid: string,
        newProjectAccess: ProjectAccessDto[],
    ): Promise<void> {
        // The grants of soft-deleted groups are not listed, so they are not
        // in `newProjectAccess` either. They stay, so a group that comes back
        // into the access config gets its access back.
        await transaction
            .createQueryBuilder()
            .delete()
            .from(ProjectAccessEntity)
            .where('"projectUuid" = :projectUuid', { projectUuid })
            .andWhere(
                '"accessGroupUuid" IN (SELECT "uuid" FROM "access_group" WHERE "deletedAt" IS NULL)',
            )
            .execute();

        // set the new access rights
        const accessUpdates = newProjectAccess.map((access) =>
            transaction.upsert(
                ProjectAccessEntity,
                {
                    project: { uuid: projectUuid },
                    accessGroup: { uuid: access.uuid },
                    rights: access.rights,
                    expirationDate: access.expirationDate ?? null,
                },
                {
                    conflictPaths: ['project.uuid', 'accessGroup.uuid'],
                    // must match the predicate of the partial unique index
                    indexPredicate: '"deletedAt" IS NULL',
                },
            ),
        );

        // wait for all updates to finish
        await Promise.all(accessUpdates);
    }

    /**
     * Locks the project row until the transaction ends. Every change to a
     * project's access takes this lock first, then reads the current entries
     * and checks rights, so two changes cannot interleave between the check
     * and the write (e.g. an owner raising an entry while a writer's request
     * that saw the old value lowers it again).
     */
    private async lockProjectForAccessChange(
        transaction: EntityManager,
        projectUuid: string,
    ): Promise<ProjectEntity> {
        return transaction.findOneOrFail(ProjectEntity, {
            where: { uuid: projectUuid },
            lock: { mode: 'pessimistic_write' },
        });
    }

    /**
     * Locks the group row until the transaction ends. Changes that can take
     * edit rights away (demoting or removing members) take this lock before
     * counting the editors that stay, so each one counts after the other
     * has committed and two of them cannot leave the group without an editor.
     */
    private async lockGroupForMembershipChange(
        transaction: EntityManager,
        accessGroupUuid: string,
    ): Promise<void> {
        await transaction.findOneOrFail(AccessGroupEntity, {
            where: { uuid: accessGroupUuid },
            lock: { mode: 'pessimistic_write' },
        });
    }

    /**
     * The rights a caller needs to change the entry of `accessGroupUuid`
     * between the given rights (before and after the change; `undefined`
     * when the entry does not exist on that side). You can never touch an
     * entry above your own level, and making a project public or restricted
     * again takes `PUBLIC_ACCESS_MANAGE_RIGHTS`.
     */
    private requiredRightsToChange(
        accessGroupUuid: string,
        ...rights: (AccessGroupRights | undefined)[]
    ): AccessGroupRights {
        let required = isPublicAccessGroup(accessGroupUuid)
            ? PUBLIC_ACCESS_MANAGE_RIGHTS
            : AccessGroupRights.READ;
        for (const value of rights) {
            if (value !== undefined && value > required) required = value;
        }
        return required;
    }

    /**
     * Rejects a change to a project access entry unless the caller holds
     * `requiredRightsToChange` for it. This covers granting, raising,
     * lowering and removing rights.
     *
     * The caller's rights come from `hasProjectRights`, which ignores expired
     * memberships and lets global admins through.
     */
    private async assertCanChangeProjectRights(
        transaction: EntityManager,
        projectUuid: string,
        auth: AuthHeader,
        accessGroupUuid: string,
        newRights: AccessGroupRights,
        existingRights?: AccessGroupRights,
    ): Promise<void> {
        assertGrantableAccessRights(newRights);
        await this.assertHasProjectRights(
            transaction,
            projectUuid,
            auth,
            this.requiredRightsToChange(
                accessGroupUuid,
                newRights,
                existingRights,
            ),
        );
    }

    private async assertHasProjectRights(
        transaction: EntityManager,
        projectUuid: string,
        auth: AuthHeader,
        requiredRights: AccessGroupRights,
    ): Promise<void> {
        // on the transaction's connection, see `hasProjectRights`
        const hasRights = await this.accessQueryService.hasProjectRights(
            projectUuid,
            auth,
            requiredRights,
            transaction,
        );
        if (!hasRights) {
            throw new ConflictException(
                'You cannot grant, change or remove project access rights above your own',
            );
        }
    }

    private async checkProjectAccessModificationPreConditions(
        transaction: EntityManager,
        projectUuid: string,
        newProjectAccess: ProjectAccessDto[],
        auth: AuthHeader,
    ): Promise<void> {
        const currentAccess = await transaction.find(ProjectAccessEntity, {
            where: {
                project: { uuid: projectUuid },
            },
            relations: {
                accessGroup: true,
            },
        });

        const currentRights = new Map<string, AccessGroupRights>();
        const currentEnd = new Map<string, number | undefined>();
        for (const access of currentAccess) {
            if (access.accessGroup) {
                const uuid = access.accessGroup.uuid.toLowerCase();
                currentRights.set(uuid, access.rights);
                currentEnd.set(uuid, access.expirationDate?.getTime());
            }
        }
        // `newProjectAccess` is normalized by `updateProjectAccess`
        const newRights = new Map<string, AccessGroupRights>();
        const changedEnd = new Set<string>();
        const now = Date.now();
        for (const access of newProjectAccess) {
            // the rows are upserted in parallel, so with a duplicate either
            // value could end up stored, whatever was checked here
            if (newRights.has(access.uuid)) {
                throw new ConflictException(
                    'Each access group may only appear once',
                );
            }
            newRights.set(access.uuid, access.rights);

            const end = access.expirationDate?.getTime();
            if (end === currentEnd.get(access.uuid)) continue;
            changedEnd.add(access.uuid);
            // an unchanged, already ended entry may be saved again as it is
            if (end !== undefined && end <= now) {
                throw new BadRequestException(
                    'The end of access must be in the future',
                );
            }
        }

        // every entry that is added, changed or removed (a removed entry is
        // one that is missing from the new list, the update replaces all)
        let requiredRights: AccessGroupRights | undefined;
        const requireAtLeast = (rights: AccessGroupRights): void => {
            if (requiredRights === undefined || rights > requiredRights)
                requiredRights = rights;
        };
        for (const [uuid, rights] of newRights) {
            const before = currentRights.get(uuid);
            // setting or clearing the end counts as changing the entry
            if (before === rights && !changedEnd.has(uuid)) continue;
            requireAtLeast(this.requiredRightsToChange(uuid, rights, before));
        }
        for (const [uuid, rights] of currentRights) {
            if (!newRights.has(uuid))
                requireAtLeast(this.requiredRightsToChange(uuid, rights));
        }

        // nothing changes: the route guard already requires write rights
        if (requiredRights === undefined) return;

        await this.assertHasProjectRights(
            transaction,
            projectUuid,
            auth,
            requiredRights,
        );
    }

    private async checkProjectAccessModificationPostConditions(
        transaction: EntityManager,
        projectUuid: string,
    ): Promise<void> {
        // at least one group with delete rights that do not end, or the
        // project is left without an owner once the date passes
        const deleteAccess = await transaction.find(ProjectAccessEntity, {
            where: { ...ownerGrant, project: { uuid: projectUuid } },
        });

        if (deleteAccess.length === 0) {
            throw new ConflictException(
                'There must be at least one group with delete rights that do not end',
            );
        }
    }

    async updateProjectAccess(
        projectUuid: string,
        newProjectAccess: ProjectAccessDto[],
        authHeader: AuthHeader,
    ): Promise<ProjectAccessListDto> {
        // PostgreSQL compares uuids case-insensitively, the checks below
        // compare strings: `abc…` and `ABC…` must count as the same group
        for (const access of newProjectAccess) {
            access.uuid = access.uuid.toLowerCase();
        }

        for (const access of newProjectAccess) {
            assertGrantableAccessRights(access.rights);
            assertValidPublicAccessRights(access.uuid, access.rights);
            if (
                isPublicAccessGroup(access.uuid) &&
                access.expirationDate !== undefined &&
                access.expirationDate !== null
            ) {
                throw new BadRequestException(
                    'Public access cannot have an end date',
                );
            }
        }

        // e.g. a group deleted while the access dialog was open
        const groupUuids = [...new Set(newProjectAccess.map((a) => a.uuid))];
        const existingGroups = await this.accessGroupRepository.count({
            where: { uuid: In(groupUuids) },
        });
        if (existingGroups !== groupUuids.length) {
            throw new NotFoundException('Access group not found');
        }

        await this.entityManager.transaction(
            async (transactionalEntityManager): Promise<void> => {
                await this.lockProjectForAccessChange(
                    transactionalEntityManager,
                    projectUuid,
                );

                await this.checkProjectAccessModificationPreConditions(
                    transactionalEntityManager,
                    projectUuid,
                    newProjectAccess,
                    authHeader,
                );

                const wasPublic = await this.isPublic(
                    transactionalEntityManager,
                    projectUuid,
                );

                await this.uncheckedProjectAccessTransactionalUpdate(
                    transactionalEntityManager,
                    projectUuid,
                    newProjectAccess,
                );

                await this.checkProjectAccessModificationPostConditions(
                    transactionalEntityManager,
                    projectUuid,
                );

                const isPublic = newProjectAccess.some((access) =>
                    isPublicAccessGroup(access.uuid),
                );
                if (wasPublic !== isPublic) {
                    await this.recordVisibilityChange(
                        transactionalEntityManager,
                        projectUuid,
                        wasPublic,
                        authHeader.user,
                    );
                }
            },
        );

        for (const access of newProjectAccess) {
            void this.accessGroupAuditService.log(
                access.uuid,
                AccessGroupEventType.UPDATE_PROJECT_ACCESS,
                {
                    projectUuid: projectUuid,
                    rights: access.rights,
                    expirationDate: access.expirationDate ?? null,
                },
                authHeader.user,
            );
        }

        return await this.accessQueryService.getProjectAccesses(
            projectUuid,
            authHeader.user,
        );
    }

    async setExpireDate(
        uuid: string,
        userUuid: string,
        expireDate: Date | 'never',
        auth?: AuthHeader,
    ): Promise<GroupMembershipDto> {
        const expirationDate = expireDate === 'never' ? null : expireDate;
        const savedMembership = await this.entityManager.transaction(
            async (transaction) => {
                await this.lockGroupForMembershipChange(transaction, uuid);

                const agu = await transaction.findOneOrFail(
                    GroupMembershipEntity,
                    {
                        where: {
                            accessGroup: { uuid },
                            user: { uuid: userUuid },
                        },
                    },
                );

                const expiresNow =
                    expirationDate !== null &&
                    expirationDate.getTime() <= Date.now();
                if (agu.canEditGroup && expiresNow) {
                    const otherEditors = await transaction.count(
                        GroupMembershipEntity,
                        {
                            where: {
                                accessGroup: { uuid },
                                user: { uuid: Not(userUuid) },
                                canEditGroup: true,
                                expirationDate: notExpired(),
                            },
                        },
                    );
                    if (otherEditors === 0) {
                        throw new ConflictException(
                            'Cannot expire the last user with edit rights',
                        );
                    }
                }

                // @ts-ignore
                agu.expirationDate = expirationDate;
                await transaction.save(agu);

                return transaction.findOneOrFail(GroupMembershipEntity, {
                    where: { uuid: agu.uuid },
                    relations: {
                        user: true,
                    },
                });
            },
        );

        void this.accessGroupAuditService.log(
            uuid,
            AccessGroupEventType.UPDATE_EXPIRE_DATE,
            { userUuid, expireDate },
            auth?.user as unknown as UserEntity,
        );

        return groupMembershipEntityToDto(savedMembership);
    }

    async setCanEditGroup(
        uuid: string,
        userUuid: string,
        canEditGroup: boolean,
        auth?: AuthHeader,
    ): Promise<GroupMembershipDto> {
        const savedMembership = await this.entityManager.transaction(
            async (transaction) => {
                await this.lockGroupForMembershipChange(transaction, uuid);

                const agu = await transaction.findOneOrFail(
                    GroupMembershipEntity,
                    {
                        where: {
                            accessGroup: { uuid },
                            user: { uuid: userUuid },
                        },
                    },
                );

                if (!canEditGroup) {
                    // count the editors that stay, ignoring expired ones:
                    // they can no longer act on the group
                    const otherEditors = await transaction.count(
                        GroupMembershipEntity,
                        {
                            where: {
                                accessGroup: { uuid },
                                user: { uuid: Not(userUuid) },
                                canEditGroup: true,
                                expirationDate: notExpired(),
                            },
                        },
                    );
                    if (otherEditors === 0) {
                        throw new ConflictException(
                            'Cannot demote the last user with edit rights',
                        );
                    }
                }

                agu.canEditGroup = canEditGroup;
                await transaction.save(agu);

                return transaction.findOneOrFail(GroupMembershipEntity, {
                    where: { uuid: agu.uuid },
                    relations: {
                        user: true,
                    },
                });
            },
        );

        void this.accessGroupAuditService.log(
            uuid,
            canEditGroup
                ? AccessGroupEventType.PROMOTE_USER
                : AccessGroupEventType.DEMOTE_USER,
            { userUuid, canEditGroup },
            auth?.user as unknown as UserEntity,
        );

        return groupMembershipEntityToDto(savedMembership);
    }
}
