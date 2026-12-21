import { MissionGuardService } from '@/endpoints/auth/mission-guard.service';
import { userEntityToDto } from '@/serialization';
import { ActionService } from '@/services/action.service';
import {
    AuthAuditService,
    type RequestOrigin,
} from '@/services/auth-audit.service';
import { ProjectGuardService } from '@/services/project-guard.service';
import { SessionService } from '@/services/session.service';
import { SystemAuditLogService } from '@/services/system-audit-log.service';
import { UserSignOutService } from '@/services/user-sign-out.service';
import { ROLE_CHANGE_LOCK } from '@/services/user.service';
import type {
    DisableUserDto,
    OffboardingItemDto,
    OwnershipTransferDto,
    UserDisabledDto,
    UserOffboardingDto,
} from '@kleinkram/api-dto';
import {
    AccessGroupAuditService,
    AccessGroupEntity,
    ActionEntity,
    ActionTemplateEntity,
    ActionTriggerEntity,
    ApiKeyEntity,
    DownloadLinkEntity,
    FileEntity,
    GroupMembershipEntity,
    ProjectAccessEntity,
    ProjectEntity,
    SessionEntity,
    TemplateAccessService,
    UserEntity,
} from '@kleinkram/backend-common';
import { FileAuditService } from '@kleinkram/backend-common/audit/file-audit.service';
import { systemUser } from '@kleinkram/backend-common/consts';
import {
    AccessGroupEventType,
    AccessGroupRights,
    AccessGroupType,
    CANCELABLE_ACTION_STATES,
    FileEventType,
    KeyTypes,
    OwnershipTransferKind,
    rightsRequiredToRunAction,
    SystemEventType,
    UserRole,
} from '@kleinkram/shared';
import {
    BadRequestException,
    ConflictException,
    Injectable,
    NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, IsNull, MoreThan, Not } from 'typeorm';
import logger from '../logger';

/**
 * Disables a user and enables them again. A disabled user keeps their data
 * and memberships, but no credential of theirs works and nothing runs as
 * them; see `docs/usage/access-control/disabling-users.md`.
 */
@Injectable()
export class UserOffboardingService {
    constructor(
        @InjectDataSource() private readonly dataSource: DataSource,
        private readonly sessionService: SessionService,
        private readonly userSignOutService: UserSignOutService,
        private readonly systemAuditLogService: SystemAuditLogService,
        private readonly authAudit: AuthAuditService,
        private readonly actionService: ActionService,
        private readonly accessGroupAudit: AccessGroupAuditService,
        private readonly fileAudit: FileAuditService,
        private readonly missionGuard: MissionGuardService,
        private readonly projectGuard: ProjectGuardService,
        private readonly templateAccess: TemplateAccessService,
    ) {}

    /** What disabling the user would end, and what it would leave ownerless. */
    async preview(userUuid: string): Promise<UserOffboardingDto> {
        const manager = this.dataSource.manager;
        const user = await manager.findOne(UserEntity, {
            where: { uuid: userUuid },
        });
        if (!user) throw new NotFoundException('User not found');
        const now = new Date();

        const [
            sessionCount,
            apiKeyCount,
            downloadLinkCount,
            activeActionCount,
            membershipCount,
            fileCount,
            items,
        ] = await Promise.all([
            manager.count(SessionEntity, {
                where: {
                    userUuid,
                    revokedAt: IsNull(),
                    expiresAt: MoreThan(now),
                },
            }),
            manager.count(ApiKeyEntity, {
                where: {
                    user: { uuid: userUuid },
                    // eslint-disable-next-line @typescript-eslint/naming-convention
                    key_type: KeyTypes.PERSONAL,
                    expiresAt: MoreThan(now),
                },
            }),
            manager.count(DownloadLinkEntity, {
                where: {
                    createdByUuid: userUuid,
                    revokedAt: IsNull(),
                    expiresAt: MoreThan(now),
                },
            }),
            manager.count(ActionEntity, {
                where: {
                    creator: { uuid: userUuid },
                    state: In([...CANCELABLE_ACTION_STATES]),
                },
            }),
            manager.count(GroupMembershipEntity, {
                where: {
                    user: { uuid: userUuid },
                    accessGroup: { type: Not(AccessGroupType.PRIMARY) },
                },
            }),
            manager.count(FileEntity, {
                where: { creator: { uuid: userUuid } },
            }),
            this.ownedItems(manager, userUuid),
        ]);

        return {
            user: userEntityToDto(user, false, true),
            sessionCount,
            apiKeyCount,
            downloadLinkCount,
            activeActionCount,
            membershipCount,
            fileCount,
            items,
        };
    }

    async disable(
        admin: UserEntity,
        userUuid: string,
        body: DisableUserDto,
        origin: RequestOrigin,
    ): Promise<UserDisabledDto> {
        if (userUuid === admin.uuid) {
            throw new BadRequestException('You cannot disable yourself.');
        }
        if (userUuid === systemUser.uuid) {
            throw new BadRequestException(
                'The system user cannot be disabled.',
            );
        }
        const transfers = (body.transfers ?? []).filter(
            (transfer) => transfer.toUserUuid !== null,
        );
        const transferKeys = new Set(
            transfers.map((transfer) => `${transfer.kind}:${transfer.uuid}`),
        );
        if (transferKeys.size !== transfers.length) {
            throw new BadRequestException(
                'Each item can be transferred only once.',
            );
        }

        const result = await this.dataSource.transaction(async (manager) => {
            // serializes with promotions, demotions and other disables, so two
            // admins cannot disable or demote each other at the same time and
            // no item goes to a user who is being disabled
            await manager.query('SELECT pg_advisory_xact_lock($1)', [
                ROLE_CHANGE_LOCK,
            ]);
            const recipients = await this.loadRecipients(
                manager,
                userUuid,
                transfers,
            );
            const user = await manager.findOne(UserEntity, {
                where: { uuid: userUuid },
                select: {
                    uuid: true,
                    name: true,
                    email: true,
                    role: true,
                    disabledAt: true,
                },
                lock: { mode: 'pessimistic_write' },
            });
            if (!user) throw new NotFoundException('User not found');
            if (user.disabledAt) {
                throw new ConflictException('The user is already disabled.');
            }
            if (
                (user.email ?? '').trim().toLowerCase() !==
                body.email.trim().toLowerCase()
            ) {
                throw new BadRequestException(
                    'The email does not match the user.',
                );
            }
            if (user.role === UserRole.ADMIN) {
                const otherAdmins = await manager.count(UserEntity, {
                    where: {
                        role: UserRole.ADMIN,
                        disabledAt: IsNull(),
                        uuid: Not(userUuid),
                    },
                });
                if (otherAdmins === 0) {
                    throw new ConflictException(
                        'The last active admin cannot be disabled.',
                    );
                }
            }

            const items = await this.ownedItems(manager, userUuid);
            await this.assertTransfersPossible(
                manager,
                items,
                transfers,
                recipients,
            );

            await manager.update(
                UserEntity,
                { uuid: userUuid },
                {
                    disabledAt: () => 'now()',
                    disabledBy: { uuid: admin.uuid },
                    disabledReason: body.reason?.trim()
                        ? body.reason.trim()
                        : null,
                },
            );
            const sessionCount = await this.sessionService.revokeAllOfUser(
                userUuid,
                'admin',
                undefined,
                manager,
            );
            const apiKeyCount =
                await this.userSignOutService.revokePersonalApiKeys(
                    manager,
                    admin,
                    userUuid,
                );
            const downloadLinkCount = await this.revokeDownloadLinks(
                manager,
                admin,
                userUuid,
            );
            await this.lockTransferTargets(manager, transfers, recipients);
            const transferred: Record<string, unknown>[] = [];
            for (const transfer of transfers) {
                const recipient = recipients.get(transfer.toUserUuid ?? '');
                if (!recipient) continue;
                await this.transfer(
                    manager,
                    admin,
                    userUuid,
                    transfer,
                    recipient,
                );
                transferred.push({
                    kind: transfer.kind,
                    uuid: transfer.uuid,
                    name: items.find((item) => item.uuid === transfer.uuid)
                        ?.name,
                    toUserUuid: recipient.uuid,
                    toUserName: recipient.name,
                });
            }

            await this.systemAuditLogService.recordUserStatusChange(
                SystemEventType.USER_DISABLED,
                admin,
                { uuid: user.uuid, name: user.name },
                {
                    ...(body.reason?.trim()
                        ? { reason: body.reason.trim() }
                        : {}),
                    sessionCount,
                    apiKeyCount,
                    downloadLinkCount,
                    transferred,
                },
                manager,
            );
            return {
                sessionCount,
                apiKeyCount,
                downloadLinkCount,
                transferredCount: transferred.length,
            };
        });

        await this.authAudit.recordSessionsRevoked(
            admin.uuid,
            userUuid,
            'admin',
            result.sessionCount,
            origin,
            result.apiKeyCount,
        );
        const canceledActionCount = await this.cancelActions(admin, userUuid);
        return { success: true, ...result, canceledActionCount };
    }

    /**
     * Lets the user sign in again. Memberships were kept and count again;
     * revoked sessions, keys and links stay revoked.
     */
    async enable(admin: UserEntity, userUuid: string): Promise<void> {
        await this.dataSource.transaction(async (manager) => {
            const user = await manager.findOne(UserEntity, {
                where: { uuid: userUuid },
                select: { uuid: true, name: true, disabledAt: true },
                lock: { mode: 'pessimistic_write' },
            });
            if (!user) throw new NotFoundException('User not found');
            if (!user.disabledAt) {
                throw new ConflictException('The user is not disabled.');
            }
            await manager.update(
                UserEntity,
                { uuid: userUuid },
                { disabledAt: null, disabledBy: null, disabledReason: null },
            );
            await this.systemAuditLogService.recordUserStatusChange(
                SystemEventType.USER_ENABLED,
                admin,
                { uuid: user.uuid, name: user.name },
                { disabledAt: user.disabledAt.toISOString() },
                manager,
            );
        });
    }

    /**
     * Everything of the user that runs as them or that only they can manage:
     * triggers, templates of their personal group, custom groups in which no
     * other active member can edit, and projects their personal group alone
     * can delete.
     */
    private async ownedItems(
        manager: EntityManager,
        userUuid: string,
    ): Promise<OffboardingItemDto[]> {
        const primaryGroupUuid = await this.primaryGroupOf(manager, userUuid);

        const triggers: {
            uuid: string;
            name: string;
            type: string;
            missionName: string | null;
            projectName: string;
        }[] = await manager.query(
            `SELECT t.uuid, t.name, t.type, m.name AS "missionName", p.name AS "projectName"
             FROM action_trigger t
             LEFT JOIN mission m ON m.uuid = t."missionUuid" AND m."deletedAt" IS NULL
             JOIN project p ON p.uuid = COALESCE(t."projectUuid", m."projectUuid") AND p."deletedAt" IS NULL
             WHERE t."creatorUuid" = $1 AND t."deletedAt" IS NULL
               AND (t."missionUuid" IS NULL OR m.uuid IS NOT NULL)
             ORDER BY p.name, m.name NULLS FIRST, t.name`,
            [userUuid],
        );

        const templates: { uuid: string; name: string; versions: number }[] =
            primaryGroupUuid
                ? await manager.query(
                      `SELECT DISTINCT ON (t.name) t.uuid, t.name,
                              count(*) OVER (PARTITION BY t.name)::int AS versions
                       FROM action_template t
                       WHERE t."ownerGroupUuid" = $1 AND t."deletedAt" IS NULL
                         AND NOT t."isSystem" AND NOT t."isArchived"
                       ORDER BY t.name, t.version DESC`,
                      [primaryGroupUuid],
                  )
                : [];

        const groups: { uuid: string; name: string; members: number }[] =
            await manager.query(
                `SELECT g.uuid, g.name,
                        (SELECT count(*) FROM group_membership x
                         JOIN "user" u ON u.uuid = x."userUuid"
                         WHERE x."accessGroupUuid" = g.uuid AND x."deletedAt" IS NULL
                           AND u."disabledAt" IS NULL)::int AS members
                 FROM access_group g
                 JOIN group_membership gm ON gm."accessGroupUuid" = g.uuid
                 WHERE gm."userUuid" = $1 AND gm."canEditGroup"
                   AND gm."deletedAt" IS NULL
                   AND (gm."expirationDate" IS NULL OR gm."expirationDate" > now())
                   AND g.type = $2 AND g."deletedAt" IS NULL
                   AND NOT EXISTS (
                       SELECT 1 FROM group_membership o
                       JOIN "user" ou ON ou.uuid = o."userUuid"
                       WHERE o."accessGroupUuid" = g.uuid AND o."userUuid" <> $1
                         AND o."canEditGroup" AND ou."disabledAt" IS NULL
                         AND o."deletedAt" IS NULL
                         AND (o."expirationDate" IS NULL OR o."expirationDate" > now()))
                 ORDER BY g.name`,
                [userUuid, AccessGroupType.CUSTOM],
            );

        const projects: { uuid: string; name: string; missions: number }[] =
            primaryGroupUuid
                ? await manager.query(
                      `SELECT p.uuid, p.name,
                              (SELECT count(*) FROM mission m
                               WHERE m."projectUuid" = p.uuid AND m."deletedAt" IS NULL)::int AS missions
                       FROM project p
                       JOIN project_access pa ON pa."projectUuid" = p.uuid
                       WHERE pa."accessGroupUuid" = $1 AND pa.rights >= $2
                         AND pa."deletedAt" IS NULL
                         AND (pa."expirationDate" IS NULL OR pa."expirationDate" > now())
                         AND p."deletedAt" IS NULL
                         AND NOT EXISTS (
                             SELECT 1 FROM project_access o
                             JOIN access_group og ON og.uuid = o."accessGroupUuid"
                             JOIN group_membership om ON om."accessGroupUuid" = og.uuid
                             JOIN "user" ou ON ou.uuid = om."userUuid"
                             WHERE o."projectUuid" = p.uuid AND o."accessGroupUuid" <> $1
                               AND o.rights >= $2 AND o."deletedAt" IS NULL
                               AND (o."expirationDate" IS NULL OR o."expirationDate" > now())
                               AND og."deletedAt" IS NULL
                               AND om."deletedAt" IS NULL
                               AND (om."expirationDate" IS NULL OR om."expirationDate" > now())
                               AND ou."disabledAt" IS NULL
                               AND om."userUuid" <> $3)
                       ORDER BY p.name`,
                      [
                          primaryGroupUuid,
                          String(AccessGroupRights.DELETE),
                          userUuid,
                      ],
                  )
                : [];

        return [
            ...triggers.map((trigger) => ({
                kind: OwnershipTransferKind.TRIGGER,
                uuid: trigger.uuid,
                name: trigger.name,
                detail: trigger.missionName
                    ? `${trigger.projectName} / ${trigger.missionName}`
                    : trigger.projectName,
                type: trigger.type,
            })),
            ...templates.map((template) => ({
                kind: OwnershipTransferKind.TEMPLATE,
                uuid: template.uuid,
                name: template.name,
                detail: `${String(template.versions)} ${template.versions === 1 ? 'version' : 'versions'}`,
                type: '',
            })),
            ...groups.map((group) => ({
                kind: OwnershipTransferKind.ACCESS_GROUP,
                uuid: group.uuid,
                name: group.name,
                detail: `${String(group.members)} ${group.members === 1 ? 'member' : 'members'}`,
                type: '',
            })),
            ...projects.map((project) => ({
                kind: OwnershipTransferKind.PROJECT,
                uuid: project.uuid,
                name: project.name,
                detail: `${String(project.missions)} ${project.missions === 1 ? 'mission' : 'missions'}`,
                type: '',
            })),
        ];
    }

    /**
     * Locks the projects and groups the transfers change, projects first and
     * each kind in uuid order: the order every access change locks them in.
     */
    private async lockTransferTargets(
        manager: EntityManager,
        transfers: OwnershipTransferDto[],
        recipients: Map<string, UserEntity>,
    ): Promise<void> {
        const projectTransfers = transfers.filter(
            (transfer) => transfer.kind === OwnershipTransferKind.PROJECT,
        );
        const projectUuids = projectTransfers
            .map((transfer) => transfer.uuid)
            // eslint-disable-next-line unicorn/no-array-sort
            .sort();
        const groupUuids = new Set(
            transfers
                .filter(
                    (transfer) =>
                        transfer.kind === OwnershipTransferKind.ACCESS_GROUP,
                )
                .map((transfer) => transfer.uuid),
        );
        for (const transfer of projectTransfers) {
            const recipient = recipients.get(transfer.toUserUuid ?? '');
            if (!recipient) continue;
            const group = await this.primaryGroupOf(manager, recipient.uuid);
            if (group) groupUuids.add(group);
        }
        for (const projectUuid of projectUuids) {
            await manager.findOne(ProjectEntity, {
                where: { uuid: projectUuid },
                lock: { mode: 'pessimistic_write' },
            });
        }
        // eslint-disable-next-line unicorn/no-array-sort
        for (const groupUuid of [...groupUuids].sort()) {
            await manager.findOne(AccessGroupEntity, {
                where: { uuid: groupUuid },
                lock: { mode: 'pessimistic_write' },
            });
        }
    }

    private async primaryGroupOf(
        manager: EntityManager,
        userUuid: string,
    ): Promise<string | undefined> {
        const membership = await manager.findOne(GroupMembershipEntity, {
            where: {
                user: { uuid: userUuid },
                accessGroup: { type: AccessGroupType.PRIMARY },
            },
            relations: { accessGroup: true },
        });
        return membership?.accessGroup?.uuid;
    }

    /** The recipients of `transfers`, all active users other than the leaver. */
    private async loadRecipients(
        manager: EntityManager,
        userUuid: string,
        transfers: OwnershipTransferDto[],
    ): Promise<Map<string, UserEntity>> {
        const uuids = [
            ...new Set(transfers.map((transfer) => transfer.toUserUuid ?? '')),
        ];
        if (uuids.length === 0) return new Map();
        const users = await manager.find(UserEntity, {
            where: { uuid: In(uuids) },
        });
        const byUuid = new Map(users.map((user) => [user.uuid, user]));
        for (const uuid of uuids) {
            const user = byUuid.get(uuid);
            if (!user || uuid === systemUser.uuid) {
                throw new BadRequestException(`Unknown recipient ${uuid}`);
            }
            if (uuid === userUuid) {
                throw new BadRequestException(
                    'Items cannot be handed to the user being disabled.',
                );
            }
            if (user.disabledAt) {
                throw new BadRequestException(
                    `${user.name} is disabled and cannot take items over.`,
                );
            }
        }
        return byUuid;
    }

    /**
     * Each transfer must name an item of the user, and a trigger's new
     * creator must be able to run it: it launches as them from now on. The
     * rights they get from the other transfers of the same request count,
     * because those are applied in the same transaction.
     */
    private async assertTransfersPossible(
        manager: EntityManager,
        items: OffboardingItemDto[],
        transfers: OwnershipTransferDto[],
        recipients: Map<string, UserEntity>,
    ): Promise<void> {
        for (const transfer of transfers) {
            const item = items.find(
                (candidate) =>
                    candidate.kind === transfer.kind &&
                    candidate.uuid === transfer.uuid,
            );
            if (!item) {
                throw new BadRequestException(
                    `${transfer.kind} ${transfer.uuid} is not an item of this user.`,
                );
            }
            const recipient = recipients.get(transfer.toUserUuid ?? '');
            if (
                recipient &&
                transfer.kind === OwnershipTransferKind.TRIGGER &&
                !(await this.mayRunTrigger(
                    manager,
                    recipient,
                    transfer.uuid,
                    await this.grantedBy(manager, items, transfers, recipient),
                ))
            ) {
                throw new BadRequestException(
                    `${recipient.name} cannot run the trigger "${item.name}": they need the rights its template asks for on its mission and access to the template.`,
                );
            }
        }
    }

    /**
     * What `recipient` receives through `transfers`: project rights by
     * project uuid and the names of the templates that become theirs.
     */
    private async grantedBy(
        manager: EntityManager,
        items: OffboardingItemDto[],
        transfers: OwnershipTransferDto[],
        recipient: UserEntity,
    ): Promise<{
        projectRights: Map<string, AccessGroupRights>;
        templateNames: Set<string>;
    }> {
        const toRecipient = transfers.filter(
            (transfer) => transfer.toUserUuid === recipient.uuid,
        );
        const projectRights = new Map<string, AccessGroupRights>();
        const grant = (projectUuid: string, rights: AccessGroupRights) => {
            projectRights.set(
                projectUuid,
                Math.max(
                    projectRights.get(projectUuid) ?? 0,
                    rights,
                ) as AccessGroupRights,
            );
        };
        const groupUuids: string[] = [];
        const templateNames = new Set<string>();
        for (const transfer of toRecipient) {
            switch (transfer.kind) {
                case OwnershipTransferKind.PROJECT: {
                    grant(transfer.uuid, AccessGroupRights.DELETE);
                    break;
                }
                case OwnershipTransferKind.ACCESS_GROUP: {
                    groupUuids.push(transfer.uuid);
                    break;
                }
                case OwnershipTransferKind.TEMPLATE: {
                    const name = items.find(
                        (item) =>
                            item.kind === OwnershipTransferKind.TEMPLATE &&
                            item.uuid === transfer.uuid,
                    )?.name;
                    if (name) templateNames.add(name);
                    break;
                }
                case OwnershipTransferKind.TRIGGER: {
                    break;
                }
            }
        }
        if (groupUuids.length > 0) {
            const accesses = await manager.find(ProjectAccessEntity, {
                where: { accessGroup: { uuid: In(groupUuids) } },
                relations: { project: true },
            });
            for (const access of accesses) {
                if (
                    access.project &&
                    (!access.expirationDate ||
                        access.expirationDate.getTime() > Date.now())
                ) {
                    grant(access.project.uuid, access.rights);
                }
            }
        }
        return { projectRights, templateNames };
    }

    private async mayRunTrigger(
        manager: EntityManager,
        recipient: UserEntity,
        triggerUuid: string,
        granted: {
            projectRights: Map<string, AccessGroupRights>;
            templateNames: Set<string>;
        },
    ): Promise<boolean> {
        const trigger = await manager.findOneOrFail(ActionTriggerEntity, {
            where: { uuid: triggerUuid },
            relations: { template: true, mission: { project: true } },
        });
        const required = rightsRequiredToRunAction(
            trigger.template.accessRights,
        );
        const projectUuid =
            trigger.projectUuid ?? trigger.mission?.project?.uuid ?? '';
        const placeAllowed =
            (granted.projectRights.get(projectUuid) ?? -1) >= required ||
            (trigger.missionUuid
                ? await this.missionGuard.canAccessMission(
                      recipient,
                      trigger.missionUuid,
                      required,
                  )
                : await this.projectGuard.canAccessProject(
                      recipient,
                      projectUuid,
                      required,
                  ));
        if (!placeAllowed) return false;
        return (
            granted.templateNames.has(trigger.template.name) ||
            (await this.templateAccess.canUse(recipient, trigger.template))
        );
    }

    private async transfer(
        manager: EntityManager,
        admin: UserEntity,
        userUuid: string,
        transfer: OwnershipTransferDto,
        recipient: UserEntity,
    ): Promise<void> {
        switch (transfer.kind) {
            case OwnershipTransferKind.TRIGGER: {
                await manager.update(
                    ActionTriggerEntity,
                    { uuid: transfer.uuid },
                    { creatorUuid: recipient.uuid },
                );
                return;
            }
            case OwnershipTransferKind.TEMPLATE: {
                const recipientGroup = await this.primaryGroupOf(
                    manager,
                    recipient.uuid,
                );
                const leaverGroup = await this.primaryGroupOf(
                    manager,
                    userUuid,
                );
                if (!recipientGroup) {
                    throw new ConflictException(
                        `${recipient.name} has no personal group.`,
                    );
                }
                if (!leaverGroup) {
                    throw new ConflictException(
                        'The user being disabled has no personal group.',
                    );
                }
                const { name } = await manager.findOneOrFail(
                    ActionTemplateEntity,
                    { where: { uuid: transfer.uuid }, select: { name: true } },
                );
                // the lock every change to a template's versions takes
                await manager.query(
                    `SELECT pg_advisory_xact_lock(hashtext('action_template:' || $1))`,
                    [name],
                );
                await manager.update(
                    ActionTemplateEntity,
                    { name, ownerGroupUuid: leaverGroup },
                    { ownerGroupUuid: recipientGroup },
                );
                return;
            }
            case OwnershipTransferKind.ACCESS_GROUP: {
                await this.makeGroupEditor(
                    manager,
                    admin,
                    transfer.uuid,
                    recipient,
                );
                return;
            }
            case OwnershipTransferKind.PROJECT: {
                await this.grantProjectDelete(
                    manager,
                    admin,
                    transfer.uuid,
                    recipient,
                );
                return;
            }
        }
    }

    private async makeGroupEditor(
        manager: EntityManager,
        admin: UserEntity,
        groupUuid: string,
        recipient: UserEntity,
    ): Promise<void> {
        const group = await manager.findOneOrFail(AccessGroupEntity, {
            where: { uuid: groupUuid },
            lock: { mode: 'pessimistic_write' },
        });
        const membership = await manager.findOne(GroupMembershipEntity, {
            where: {
                accessGroup: { uuid: groupUuid },
                user: { uuid: recipient.uuid },
            },
        });
        if (membership) {
            await manager.update(
                GroupMembershipEntity,
                { uuid: membership.uuid },
                { canEditGroup: true, expirationDate: null as unknown as Date },
            );
            await this.accessGroupAudit.logWith(
                manager,
                group,
                AccessGroupEventType.PROMOTE_USER,
                { userUuid: recipient.uuid },
                admin,
            );
            return;
        }
        await manager.insert(GroupMembershipEntity, {
            accessGroup: { uuid: groupUuid },
            user: { uuid: recipient.uuid },
            canEditGroup: true,
        });
        await this.accessGroupAudit.logWith(
            manager,
            group,
            AccessGroupEventType.ADD_USER,
            { userUuid: recipient.uuid, canEditGroup: true },
            admin,
        );
    }

    private async grantProjectDelete(
        manager: EntityManager,
        admin: UserEntity,
        projectUuid: string,
        recipient: UserEntity,
    ): Promise<void> {
        const groupUuid = await this.primaryGroupOf(manager, recipient.uuid);
        if (!groupUuid) {
            throw new ConflictException(
                `${recipient.name} has no personal group.`,
            );
        }
        // project before group, the order every access change locks them in
        await manager.findOneOrFail(ProjectEntity, {
            where: { uuid: projectUuid },
            lock: { mode: 'pessimistic_write' },
        });
        const group = await manager.findOneOrFail(AccessGroupEntity, {
            where: { uuid: groupUuid },
            lock: { mode: 'pessimistic_write' },
        });
        const existing = await manager.findOne(ProjectAccessEntity, {
            where: {
                accessGroup: { uuid: groupUuid },
                project: { uuid: projectUuid },
            },
        });
        if (existing) {
            existing.rights = AccessGroupRights.DELETE;
            existing.expirationDate = null;
            await manager.save(existing);
        } else {
            await manager.insert(ProjectAccessEntity, {
                rights: AccessGroupRights.DELETE,
                accessGroup: { uuid: groupUuid },
                project: { uuid: projectUuid },
            });
        }
        await this.accessGroupAudit.logWith(
            manager,
            group,
            existing
                ? AccessGroupEventType.UPDATE_PROJECT_ACCESS
                : AccessGroupEventType.ADD_PROJECT,
            { projectUuid, rights: AccessGroupRights.DELETE },
            admin,
        );
    }

    private async revokeDownloadLinks(
        manager: EntityManager,
        admin: UserEntity,
        userUuid: string,
    ): Promise<number> {
        const links = await manager.find(DownloadLinkEntity, {
            where: {
                createdByUuid: userUuid,
                revokedAt: IsNull(),
                expiresAt: MoreThan(new Date()),
            },
            relations: { file: { mission: true } },
        });
        for (const link of links) {
            await manager.update(
                DownloadLinkEntity,
                { uuid: link.uuid },
                { revokedAt: () => 'now()', revokedByUuid: admin.uuid },
            );
            if (!link.file) continue;
            await this.fileAudit.logInTransaction(
                manager,
                FileEventType.DOWNLOAD_LINK_REVOKED,
                {
                    fileUuid: link.file.uuid,
                    filename: link.file.filename,
                    missionUuid: link.file.mission?.uuid ?? '',
                    actor: admin,
                    details: { linkId: link.uuid },
                },
                true,
            );
        }
        return links.length;
    }

    /**
     * Cancels the user's queued and running actions. One that cannot be
     * canceled here still fails when a worker picks it up, and its key stops
     * working at once.
     */
    private async cancelActions(
        admin: UserEntity,
        userUuid: string,
    ): Promise<number> {
        const actions = await this.dataSource.manager.find(ActionEntity, {
            where: {
                creator: { uuid: userUuid },
                state: In([...CANCELABLE_ACTION_STATES]),
            },
            select: { uuid: true },
        });
        let canceled = 0;
        for (const action of actions) {
            try {
                await this.actionService.cancel(action.uuid, admin.uuid);
                canceled++;
            } catch (error) {
                logger.warn(
                    `Could not cancel action ${action.uuid} of disabled user ${userUuid}: ${error instanceof Error ? error.message : String(error)}`,
                );
            }
        }
        return canceled;
    }
}
