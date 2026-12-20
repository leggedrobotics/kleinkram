import {
    AccessGroupConfig,
    AccessGroupType,
    PUBLIC_ACCESS_GROUP,
} from '@kleinkram/shared';
import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { affiliationGroupUuidsFor, LoginIdentity } from '../access-config';
import { AccessGroupEntity } from '../entities/auth/access-group.entity';
import { AccountEntity } from '../entities/auth/account.entity';
import { GroupMembershipEntity } from '../entities/auth/group-membership.entity';
import { UserEntity } from '../entities/user/user.entity';

@Injectable()
export class AffiliationGroupService {
    private readonly logger = new Logger(AffiliationGroupService.name);

    constructor(
        @InjectRepository(AccessGroupEntity)
        private accessGroupRepository: Repository<AccessGroupEntity>,
        @InjectRepository(GroupMembershipEntity)
        private groupMembershipRepository: Repository<GroupMembershipEntity>,
    ) {}

    /**
     * Create the affiliation groups of the access group config. Groups that
     * already exist are renamed to match the config, and soft-deleted
     * groups are restored. Memberships are not touched.
     *
     * @param config
     */
    async upsertAccessGroups(config: AccessGroupConfig): Promise<void> {
        await Promise.all(
            config.access_groups.map(async (group) => {
                const existing = await this.accessGroupRepository.findOne({
                    where: { uuid: group.uuid },
                    withDeleted: true,
                    select: { uuid: true, name: true, deletedAt: true },
                });
                if (!existing) {
                    // TODO: persist group.rights once AccessGroupEntity has a rights column
                    const newGroup = this.accessGroupRepository.create({
                        name: group.name,
                        uuid: group.uuid,
                        type: AccessGroupType.AFFILIATION,
                        creator: {},
                    });
                    return this.accessGroupRepository.save(newGroup);
                }
                // TODO: sync group.rights on update once AccessGroupEntity has a rights column
                const needsUpdate =
                    (existing.deletedAt as Date | null) !== null ||
                    existing.name !== group.name;
                if (!needsUpdate) return;
                existing.deletedAt = null as unknown as Date;
                existing.name = group.name;
                return this.accessGroupRepository.save(existing);
            }),
        );
    }

    /**
     * Sync affiliation groups and memberships with the access group config.
     * Creates missing groups, updates names, soft-deletes stale groups,
     * and reconciles user memberships with the entries of `emails`, using
     * each user's email and the Google hosted domain of their last login.
     *
     * @param config
     * @param userRepository
     */
    async syncAccessGroups(
        config: AccessGroupConfig,
        userRepository: Repository<UserEntity>,
    ): Promise<void> {
        const configUuids = new Set(config.access_groups.map((g) => g.uuid));

        // 1. Upsert groups from config
        await this.upsertAccessGroups(config);

        // 2. Soft-delete stale affiliation groups not in config
        const allAffiliationGroups = await this.accessGroupRepository.find({
            where: { type: AccessGroupType.AFFILIATION },
        });
        const staleGroups = allAffiliationGroups.filter(
            (g) => !configUuids.has(g.uuid),
        );
        for (const staleGroup of staleGroups) {
            this.logger.warn(
                `Removing affiliation group "${staleGroup.name}" (${staleGroup.uuid}): not in access config`,
            );
            await this.groupMembershipRepository.delete({
                accessGroup: { uuid: staleGroup.uuid },
            });
            await this.accessGroupRepository.softRemove(staleGroup);
        }

        // 3. Re-sync user memberships for affiliation groups
        const users = await userRepository
            .createQueryBuilder('user')
            .addSelect('user.email')
            .leftJoinAndSelect('user.account', 'account')
            .leftJoinAndSelect('user.memberships', 'membership')
            .leftJoinAndSelect('membership.accessGroup', 'accessGroup')
            .getMany();

        let added = 0;
        let removed = 0;
        for (const user of users) {
            // a disabled user keeps the memberships they had, without effect
            if (!user.email || user.disabledAt) continue;
            const result = await this.reconcileMemberships(
                config,
                user,
                {
                    email: user.email,
                    googleHostedDomain: user.account?.hostedDomain ?? null,
                },
                this.groupMembershipRepository,
            );
            added += result.added;
            removed += result.removed;
        }

        this.logger.log(
            `Synced affiliation groups: ${String(added)} memberships added, ${String(removed)} removed`,
        );
    }

    /**
     * Make the affiliation memberships of one user match `email` and the
     * Google hosted domain of their last login, as on every start: join the
     * matching groups and leave every other configured affiliation group.
     *
     * @param config the access group config
     * @param userUuid the user to sync
     * @param email the email the memberships follow
     * @param manager runs the changes inside the caller's transaction
     */
    async syncUserAffiliationGroups(
        config: AccessGroupConfig,
        userUuid: string,
        email: string,
        manager: EntityManager = this.groupMembershipRepository.manager,
    ): Promise<{ joined: string[]; left: string[] }> {
        const memberships = manager.getRepository(GroupMembershipEntity);
        const current = await memberships.find({
            where: { user: { uuid: userUuid } },
            relations: { accessGroup: true },
        });
        const account = await manager.findOne(AccountEntity, {
            where: { user: { uuid: userUuid } },
            select: { uuid: true, hostedDomain: true },
        });
        const result = await this.reconcileMemberships(
            config,
            { uuid: userUuid, memberships: current } as UserEntity,
            { email, googleHostedDomain: account?.hostedDomain ?? null },
            memberships,
        );
        return { joined: result.joined, left: result.left };
    }

    private async reconcileMemberships(
        config: AccessGroupConfig,
        user: UserEntity,
        login: LoginIdentity,
        memberships: Repository<GroupMembershipEntity>,
    ): Promise<{
        added: number;
        removed: number;
        joined: string[];
        left: string[];
    }> {
        const configUuids = new Set(config.access_groups.map((g) => g.uuid));
        const expectedUuids = affiliationGroupUuidsFor(config, login);

        const currentAffiliationMemberships = (user.memberships ?? []).filter(
            (m) =>
                m.accessGroup?.type === AccessGroupType.AFFILIATION &&
                configUuids.has(m.accessGroup.uuid),
        );

        const joined: string[] = [];
        for (const uuid of expectedUuids) {
            const alreadyMember = currentAffiliationMemberships.some(
                (m) => m.accessGroup?.uuid === uuid,
            );
            if (alreadyMember) continue;
            await memberships.save(
                memberships.create({
                    user: { uuid: user.uuid },
                    accessGroup: { uuid },
                }),
            );
            this.logger.log(
                `Added ${String(login.email)} to affiliation group ${uuid}`,
            );
            joined.push(uuid);
        }

        const left: string[] = [];
        for (const membership of currentAffiliationMemberships) {
            const uuid = membership.accessGroup?.uuid;
            if (!uuid || expectedUuids.has(uuid)) continue;
            await memberships.remove(membership);
            this.logger.log(
                `Removed ${String(login.email)} from affiliation group ${uuid}`,
            );
            left.push(uuid);
        }

        return { added: joined.length, removed: left.length, joined, left };
    }

    /**
     * Create the public access group if it does not exist yet. Granting
     * this group access to a project makes the project readable for every
     * user; see `AccessGroupType.PUBLIC`.
     */
    async createPublicAccessGroup(): Promise<void> {
        // A single atomic insert, so that several replicas starting at the
        // same time cannot race each other into a primary key violation.
        await this.accessGroupRepository
            .createQueryBuilder()
            .insert()
            .values({
                uuid: PUBLIC_ACCESS_GROUP.uuid,
                name: PUBLIC_ACCESS_GROUP.name,
                type: AccessGroupType.PUBLIC,
                // hidden from searches: the group is offered through the
                // "General access" setting of a project, not as a group
                hidden: true,
            })
            .orIgnore()
            .execute();

        // The insert is also skipped when another group already uses the
        // name; fail loudly then instead of breaking public projects later.
        const exists = await this.accessGroupRepository.exists({
            where: { uuid: PUBLIC_ACCESS_GROUP.uuid },
        });
        if (!exists) {
            throw new Error(
                `Cannot create the public access group: the name "${PUBLIC_ACCESS_GROUP.name}" is already taken by another access group.`,
            );
        }
    }

    /**
     * Create a primary access group for the user.
     *
     * @param user
     */
    async createPrimaryGroup(user: UserEntity): Promise<void> {
        let primaryGroupName = user.name;

        const exists = await this.accessGroupRepository.exists({
            where: { name: primaryGroupName },
        });

        if (exists) {
            const randomSuffix = Math.random().toString(36).slice(7);
            primaryGroupName = `${user.name} ${randomSuffix}`;
            this.logger.debug(
                `Primary group name already exists, using ${primaryGroupName}`,
            );
        }

        const primaryGroup = this.accessGroupRepository.create({
            name: primaryGroupName,
            type: AccessGroupType.PRIMARY,
            hidden: false,
            memberships: [
                {
                    canEditGroup: false,
                    user: { uuid: user.uuid },
                },
            ],
        });
        await this.accessGroupRepository.save(primaryGroup);
    }

    /**
     * Add user to the affiliation groups whose entries in `emails` match
     * the login.
     *
     * @param config
     * @param user
     * @param login the login; defaults to the user's email without a
     *   Google hosted domain
     */
    async addToAffiliationGroups(
        config: AccessGroupConfig,
        user: UserEntity,
        login?: LoginIdentity,
        manager: EntityManager = this.groupMembershipRepository.manager,
    ): Promise<void> {
        const resolvingEmail = login?.email ?? user.email;
        const accessGroups = manager.getRepository(AccessGroupEntity);
        const memberships = manager.getRepository(GroupMembershipEntity);

        if (!resolvingEmail) {
            this.logger.warn(
                `Cannot assign affiliation groups for user ${user.uuid}: no email available`,
            );
            return;
        }

        const groupUuids = affiliationGroupUuidsFor(config, {
            email: resolvingEmail,
            googleHostedDomain: login?.googleHostedDomain ?? null,
        });
        await Promise.all(
            [...groupUuids].map(async (uuid) => {
                const group = await accessGroups.findOneOrFail({
                    where: { uuid },
                });

                const existingMembership = await memberships.findOne({
                    where: {
                        user: { uuid: user.uuid },
                        accessGroup: { uuid: group.uuid },
                    },
                    relations: {
                        accessGroup: true,
                        user: true,
                    },
                });

                if (!existingMembership) {
                    const affiliationGroup = memberships.create({
                        user: { uuid: user.uuid },
                        accessGroup: { uuid: group.uuid },
                    });
                    return memberships.save(affiliationGroup);
                }
                return;
            }),
        );
    }
}
