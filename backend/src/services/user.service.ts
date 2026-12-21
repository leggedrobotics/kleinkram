import {
    actionKeyRejection,
    personalKeyRejection,
} from '@/endpoints/auth/action-key-validity';
import { isAdmin } from '@/endpoints/auth/key-scope';
import { AuthHeader } from '@/endpoints/auth/parameter-decorator';
import {
    apiKeyEntityToMetadataDto,
    userEntityToCurrentAPIUserDto,
    userEntityToDto,
} from '@/serialization';
import { EmailLookupLimiter } from '@/services/email-lookup-limiter.service';
import {
    KNOWN_USERS_SQL,
    looksLikeEmail,
    MANAGED_USERS_SQL,
    pageAfterExactMatch,
} from '@/services/known-users';
import { ACTIVE_MEMBERSHIP } from '@/services/membership-filters';
import { escapeLike } from '@/services/utilities';
import { UserDisabledException } from '@/types/user-disabled.exception';
import {
    ApiKeysDto,
    CurrentAPIUserDto,
    PermissionsDto,
    UserDto,
    UsersDto,
    UserSearchResultsDto,
} from '@kleinkram/api-dto';
import { SortOrder } from '@kleinkram/api-dto/types/pagination';
import {
    apiKeyDigest,
    ApiKeyEntity,
    externalUsersAllowed,
    GroupMembershipEntity,
    isInternalLogin,
    isWellFormedApiKey,
    MissionAccessViewEntity,
    ProjectAccessViewEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import { systemUser } from '@kleinkram/backend-common/consts';
import {
    AccessGroupConfig,
    AccessGroupRights,
    AccessGroupType,
    KeyTypes,
    UserRole,
} from '@kleinkram/shared';
import {
    BadRequestException,
    ConflictException,
    ForbiddenException,
    Injectable,
    NotFoundException,
    OnModuleInit,
    UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import {
    FindOptionsRelations,
    FindOptionsSelect,
    In,
    IsNull,
    Repository,
} from 'typeorm';

/** Columns the API key list can be sorted by (the UI's sortable columns). */
const API_KEY_SORT_FIELDS = [
    'key_type',
    'rights',
    'createdAt',
    'updatedAt',
    'deletedAt',
];

/** Key of the advisory lock that serializes promotions and demotions. */
export const ROLE_CHANGE_LOCK = 4_242_001;

const API_KEY_OF_DISABLED_USER_MESSAGE =
    'This API key was revoked because its owner is disabled. Create a new key as another user and replace it.';

@Injectable()
export class UserService implements OnModuleInit {
    constructor(
        @InjectRepository(UserEntity)
        private userRepository: Repository<UserEntity>,
        @InjectRepository(ProjectAccessViewEntity)
        private projectAccessView: Repository<ProjectAccessViewEntity>,
        @InjectRepository(ApiKeyEntity)
        private apikeyRepository: Repository<ApiKeyEntity>,
        @InjectRepository(MissionAccessViewEntity)
        private missionAccessView: Repository<MissionAccessViewEntity>,
        private readonly emailLookupLimiter: EmailLookupLimiter,
        private readonly configService: ConfigService,
    ) {}

    async onModuleInit(): Promise<void> {
        await this.userRepository.manager.transaction(async (manager) => {
            const existingSystemUser = await manager.findOne(UserEntity, {
                where: { uuid: systemUser.uuid },
            });
            if (!existingSystemUser) {
                const createdSystemUser = manager.create(
                    UserEntity,
                    systemUser,
                );
                await manager.save(createdSystemUser);
            }
        });
    }

    /**
     * Find a user by their UUID.
     *
     * @param uuid
     * @param select
     * @param relations
     */
    async findOneByUUID(
        uuid: string,
        select: FindOptionsSelect<UserEntity>,
        relations: FindOptionsRelations<UserEntity>,
    ) {
        return this.userRepository.findOneOrFail({
            where: { uuid },
            select,
            relations,
        });
    }

    /**
     * Runs under the role-change lock, so two users claiming at once cannot
     * both see no admin and both become one.
     */
    async claimAdmin(auth: AuthHeader): Promise<CurrentAPIUserDto> {
        return this.userRepository.manager.transaction(async (manager) => {
            await manager.query('SELECT pg_advisory_xact_lock($1)', [
                ROLE_CHANGE_LOCK,
            ]);
            const nrAdmins = await manager.count(UserEntity, {
                where: { role: UserRole.ADMIN },
            });
            if (nrAdmins > 0) {
                throw new ForbiddenException('Admin already exists');
            }
            const user = await manager.findOneOrFail(UserEntity, {
                where: { uuid: auth.user.uuid },
            });

            user.role = UserRole.ADMIN;
            await manager.save(user);
            return userEntityToCurrentAPIUserDto(user);
        });
    }

    async me(auth: AuthHeader): Promise<CurrentAPIUserDto> {
        const user = await this.userRepository.findOneOrFail({
            where: { uuid: auth.user.uuid },
            select: {
                uuid: true,
                name: true,
                email: true,
                role: true,
                avatarUrl: true,
            },
            relations: {
                memberships: {
                    accessGroup: true,
                    user: true,
                },
            },
        });

        return userEntityToCurrentAPIUserDto(user);
    }

    async findAll(skip: number, take: number): Promise<UsersDto> {
        const [users, count] = await this.userRepository.findAndCount({
            skip,
            take,
            where: { hidden: false },
        });

        return {
            users: users.map((u) => userEntityToDto(u)),
            count,
        };
    }

    async promoteUser(usermail: string): Promise<UserDto> {
        return this.changeRole(usermail, UserRole.ADMIN);
    }

    /**
     * Demotes an admin to a regular user. The last admin can't be demoted:
     * without an admin, `claimAdmin` lets any signed-in user make themselves
     * admin.
     */
    async demoteUser(usermail: string): Promise<UserDto> {
        return this.changeRole(usermail, UserRole.USER);
    }

    /**
     * Role changes run one at a time (a transaction-scoped advisory lock),
     * and the target's role is read inside the lock: otherwise a demotion
     * that read a role before a concurrent promotion could still remove
     * the last admin.
     */
    private async changeRole(
        usermail: string,
        role: UserRole,
    ): Promise<UserDto> {
        return this.userRepository.manager.transaction(async (manager) => {
            await manager.query('SELECT pg_advisory_xact_lock($1)', [
                ROLE_CHANGE_LOCK,
            ]);
            const user = await manager.findOne(UserEntity, {
                where: { email: usermail },
            });
            if (!user) throw new NotFoundException('User not found');
            if (user.disabledAt && role === UserRole.ADMIN) {
                throw new ConflictException(
                    'The user is disabled. Enable the user first.',
                );
            }

            // disabled admins act as nobody, so only active ones count
            if (
                user.role === UserRole.ADMIN &&
                role !== UserRole.ADMIN &&
                !user.disabledAt
            ) {
                const admins = await manager.count(UserEntity, {
                    where: { role: UserRole.ADMIN, disabledAt: IsNull() },
                });
                if (admins <= 1) {
                    throw new ConflictException("Can't demote the last admin");
                }
            }

            user.role = role;
            await manager.save(user);
            return userEntityToDto(user);
        });
    }

    /**
     * Searches users by name, or by their full email address.
     *
     * Admins search all users by name. Everyone else finds by name only the
     * users they already work with, colleagues of their affiliation groups
     * included (see {@link KNOWN_USERS_SQL}), and anyone else by their exact
     * email address, so nobody can list the instance's users.
     *
     * See {@link visibleEmails} for whose email is returned in full; everyone
     * else gets a masked hint such as "d•••••@ethz.ch" in `emailHint` to tell
     * users with the same name apart.
     */
    async search(
        requester: UserEntity,
        search: string,
        skip: number,
        take: number,
    ): Promise<UserSearchResultsDto> {
        search = search.trim();
        if (search.length < 3) return { users: [], count: 0 };

        const exactMatch = await this.findByExactEmail(requester, search);

        const query = this.userRepository
            .createQueryBuilder('user')
            .where('user.name ILIKE :name', { name: `%${escapeLike(search)}%` })
            .andWhere('user.hidden = :hidden', { hidden: false })
            .andWhere('user.disabledAt IS NULL')
            .setParameter('requesterUuid', requester.uuid)
            .addSelect('user.email')
            .orderBy('user.name', 'ASC')
            .addOrderBy('user.uuid', 'ASC');
        if (!this.searchesEveryone(requester)) {
            query.andWhere(
                `(user.uuid = :requesterUuid OR user.uuid IN (${KNOWN_USERS_SQL}))`,
            );
        }
        if (exactMatch) {
            query.andWhere('user.uuid <> :exactUuid', {
                exactUuid: exactMatch.uuid,
            });
        }
        const [users, count] = await pageAfterExactMatch(
            query,
            exactMatch,
            skip,
            take,
        );
        const visibleEmails = await this.visibleEmails(
            requester,
            users,
            exactMatch?.uuid,
        );

        return {
            users: users.map((user) => {
                const email = user.email ?? null;
                const visible = visibleEmails.has(user.uuid);
                // serialized without the includeEmail group: the full
                // address is only set below when the rule allows it
                const dto = userEntityToDto(user);
                return {
                    uuid: dto.uuid,
                    name: dto.name,
                    avatarUrl: dto.avatarUrl,
                    email: visible ? email : null,
                    emailHint: visible ? email : maskEmail(email),
                };
            }),
            count,
        };
    }

    /** Whether the requester may search all users and groups by name */
    searchesEveryone(requester: UserEntity): boolean {
        return isAdmin(requester);
    }

    /**
     * The visible, active user whose email address is exactly `search`, ignoring
     * case. Lookups by users other than admins count towards the
     * {@link EmailLookupLimiter}.
     */
    async findByExactEmail(
        requester: UserEntity,
        search: string,
    ): Promise<UserEntity | null> {
        if (!looksLikeEmail(search)) return null;
        if (!isAdmin(requester)) {
            await this.emailLookupLimiter.consume(requester.uuid);
        }
        return this.userRepository
            .createQueryBuilder('user')
            .addSelect('user.email')
            .where('LOWER(user.email) = LOWER(:email)', { email: search })
            .andWhere('user.hidden = :hidden', { hidden: false })
            .andWhere('user.disabledAt IS NULL')
            .getOne();
    }

    /**
     * The users among `users` whose full email the requester may see: all of
     * them for an admin; otherwise the exact email match, users sharing an
     * affiliation group with the requester, and users whose access the
     * requester manages (see {@link MANAGED_USERS_SQL}).
     */
    async visibleEmails(
        requester: UserEntity,
        users: Pick<UserEntity, 'uuid'>[],
        exactMatchUuid?: string,
    ): Promise<Set<string>> {
        const userUuids = users.map((user) => user.uuid);
        if (isAdmin(requester)) return new Set(userUuids);
        const visible = await this.usersSharingAffiliation(
            requester.uuid,
            userUuids,
        );
        if (exactMatchUuid !== undefined) visible.add(exactMatchUuid);
        const rest = userUuids.filter((uuid) => !visible.has(uuid));
        if (rest.length > 0) {
            const managed: { uuid: string }[] = await this.userRepository
                .createQueryBuilder('user')
                .select('user.uuid', 'uuid')
                .where('user.uuid IN (:...rest)', { rest })
                .andWhere(`user.uuid IN (${MANAGED_USERS_SQL})`)
                .setParameter('requesterUuid', requester.uuid)
                .getRawMany();
            for (const row of managed) visible.add(row.uuid);
        }
        return visible;
    }

    /**
     * The users among `userUuids` that are active members of an affiliation
     * group the requester is also an active member of.
     */
    private async usersSharingAffiliation(
        requesterUuid: string,
        userUuids: string[],
    ): Promise<Set<string>> {
        if (userUuids.length === 0) return new Set();
        const memberships = this.userRepository.manager.getRepository(
            GroupMembershipEntity,
        );

        const requesterGroups: { uuid: string }[] = await memberships
            .createQueryBuilder('membership')
            .innerJoin('membership.accessGroup', 'accessGroup')
            .innerJoin('membership.user', 'member')
            .select('accessGroup.uuid', 'uuid')
            .where('member.uuid = :requesterUuid', { requesterUuid })
            .andWhere('accessGroup.type = :type', {
                type: AccessGroupType.AFFILIATION,
            })
            .andWhere(ACTIVE_MEMBERSHIP('membership'))
            .getRawMany();
        if (requesterGroups.length === 0) return new Set();

        const sharing: { uuid: string }[] = await memberships
            .createQueryBuilder('membership')
            .innerJoin('membership.accessGroup', 'accessGroup')
            .innerJoin('membership.user', 'member')
            .select('DISTINCT member.uuid', 'uuid')
            .where('accessGroup.uuid IN (:...groupUuids)', {
                groupUuids: requesterGroups.map((group) => group.uuid),
            })
            .andWhere('member.uuid IN (:...userUuids)', { userUuids })
            .andWhere(ACTIVE_MEMBERSHIP('membership'))
            .getRawMany();
        return new Set(sharing.map((row) => row.uuid));
    }

    /**
     * Get the permissions for a user, including their role,
     * default permission level, and specific project and mission permissions.
     *
     * @param userUuid - UUID of the user
     * @returns PermissionsDto
     * @throws Error if userUuid is null or empty
     */
    async getUserPermissions(userUuid: string): Promise<PermissionsDto> {
        // validate preconditions
        if (!userUuid) {
            throw new Error('User UUID is required to get permissions');
        }

        // Execute independent queries in parallel using Promise.all
        const [user, projectAccessRows, missionAccessRows] = await Promise.all([
            // Query 1: Get User and specific memberships in one go
            this.userRepository.findOne({
                where: { uuid: userUuid },
                relations: {
                    memberships: {
                        accessGroup: true,
                    },
                },
            }),

            // Query 2: Get Project Access
            this.projectAccessView.find({
                where: { userUuid: userUuid },
                select: {
                    projectUuid: true,
                    rights: true,
                },
            }),

            // Query 3: Get Mission Access
            this.missionAccessView.find({
                where: { userUuid: userUuid },
                select: {
                    missionUuid: true,
                    rights: true,
                },
            }),
        ]);

        if (!user) {
            throw new Error(`User with UUID ${userUuid} not found`);
        }

        // We check if the loaded memberships contain an AFFILIATION type
        const hasAffiliation = user.memberships?.some(
            (m) => m.accessGroup?.type === AccessGroupType.AFFILIATION,
        );

        const defaultPermission: AccessGroupRights = hasAffiliation
            ? AccessGroupRights.WRITE
            : AccessGroupRights.READ;

        // map project accesses
        const projectAccesses = projectAccessRows.map((r) => ({
            uuid: r.projectUuid,
            access: r.rights,
        }));

        const missionAccesses = missionAccessRows.map((r) => ({
            uuid: r.missionUuid,
            access: r.rights,
        }));

        return {
            role: user.role,
            defaultPermission,
            projects: projectAccesses,
            missions: missionAccesses,
        } as PermissionsDto;
    }

    /**
     * Resolves an API key to the key and the user it acts for.
     *
     * Throws 401 for a malformed, unknown, revoked or expired key. Only the
     * digest reaches the database, so a failed lookup cannot write the key
     * into a log.
     */
    async findUserByAPIKey(
        presentedKey: unknown,
    ): Promise<{ apiKey: ApiKeyEntity; user: UserEntity }> {
        if (!isWellFormedApiKey(presentedKey)) {
            throw new UnauthorizedException('malformed API key');
        }

        const apiKey = await this.apikeyRepository.findOne({
            where: { keyDigest: apiKeyDigest(presentedKey) },
            // Disable global eager loading to ensure your manual relations take precedence
            loadEagerRelations: false,
            relations: {
                user: true,
                action: {
                    template: true,
                },
                mission: {
                    project: true,
                },
                projects: true,
                missions: {
                    project: true,
                },
            },
        });
        if (!apiKey?.user) {
            throw (await this.revokedWithDisabledOwner(presentedKey))
                ? new UserDisabledException(API_KEY_OF_DISABLED_USER_MESSAGE)
                : new UnauthorizedException('unknown API key');
        }
        // the user loads with `disabledAt`; an action key acts as the
        // action's creator
        if (apiKey.user.disabledAt) {
            throw new UserDisabledException(
                apiKey.key_type === KeyTypes.ACTION
                    ? 'The creator of this action is disabled.'
                    : API_KEY_OF_DISABLED_USER_MESSAGE,
            );
        }

        const rejection =
            actionKeyRejection(apiKey) ?? personalKeyRejection(apiKey);
        if (rejection !== undefined) {
            throw new UnauthorizedException(rejection);
        }

        if (
            apiKey.key_type === KeyTypes.PERSONAL &&
            !(await this.mayStillSignIn(apiKey.user.uuid))
        ) {
            throw new UnauthorizedException(
                'API key owner may no longer sign in',
            );
        }

        const { user } = apiKey;
        return { user, apiKey };
    }

    /**
     * Whether the key was revoked together with its owner, so the client
     * learns why it stopped working instead of "unknown API key".
     */
    private async revokedWithDisabledOwner(
        presentedKey: string,
    ): Promise<boolean> {
        const revoked = await this.apikeyRepository.findOne({
            where: { keyDigest: apiKeyDigest(presentedKey) },
            withDeleted: true,
            loadEagerRelations: false,
            relations: { user: true },
            select: {
                uuid: true,
                deletedAt: true,
                user: { uuid: true, disabledAt: true },
            },
        });
        const disabledAt = revoked?.user?.disabledAt;
        // a key deleted before the disable was not revoked by it
        return (
            !!disabledAt &&
            !!revoked.deletedAt &&
            revoked.deletedAt.getTime() >= disabledAt.getTime()
        );
    }

    /**
     * With `allow_external_users: false`, a personal key stops working as
     * soon as its owner no longer qualifies, like the owner's sessions.
     * Action keys end with their run and are left alone.
     */
    private async mayStillSignIn(userUuid: string): Promise<boolean> {
        const config =
            this.configService.getOrThrow<AccessGroupConfig>('accessConfig');
        if (externalUsersAllowed(config)) return true;
        const owner = await this.userRepository.findOne({
            where: { uuid: userUuid },
            relations: { account: true },
            select: {
                uuid: true,
                email: true,
                account: { uuid: true, hostedDomain: true },
            },
        });
        return isInternalLogin(config, {
            email: owner?.email,
            googleHostedDomain: owner?.account?.hostedDomain ?? null,
        });
    }

    /**
     * Get all API keys (including soft-deleted) for a user.
     * Returns only metadata, never the actual key value.
     *
     * @param userUuid
     * @param skip
     * @param take
     * @param sortBy
     * @param sortOrder
     */
    async getApiKeysForUser(
        userUuid: string,
        skip: number,
        take: number,
        sortBy?: string,
        sortOrder: SortOrder = SortOrder.DESC,
    ): Promise<ApiKeysDto> {
        // only the columns the UI shows can be sorted by
        const sortField = sortBy ?? 'createdAt';
        if (!API_KEY_SORT_FIELDS.includes(sortField)) {
            throw new BadRequestException(
                `sortBy must be one of ${API_KEY_SORT_FIELDS.join(', ')}`,
            );
        }
        const order: Record<string, 'ASC' | 'DESC'> = {
            [sortField]: sortOrder === SortOrder.ASC ? 'ASC' : 'DESC',
        };

        const [keys, count] = await this.apikeyRepository.findAndCount({
            withDeleted: true,
            // eslint-disable-next-line @typescript-eslint/naming-convention
            where: { user: { uuid: userUuid }, key_type: KeyTypes.ACTION },
            select: {
                uuid: true,
                // eslint-disable-next-line @typescript-eslint/naming-convention
                key_type: true,
                displayHint: true,
                rights: true,
                createdAt: true,
                updatedAt: true,
                deletedAt: true,
                mission: {
                    uuid: true,
                    name: true,
                    project: {
                        uuid: true,
                    },
                },
                action: {
                    uuid: true,
                    template: {
                        name: true,
                        version: true,
                    },
                },
            },
            relations: {
                mission: {
                    project: true,
                },

                action: {
                    template: true,
                },
            },
            order,
            skip,
            take,
        });

        return {
            data: keys.map((key) => apiKeyEntityToMetadataDto(key)),
            count,
            skip,
            take,
        };
    }

    /**
     * Get the number of members in a group
     * @param uuid
     */
    async getMemberCount(uuid: string): Promise<number> {
        return this.userRepository.count({
            where: { memberships: { accessGroup: { uuid } } },
        });
    }

    /**
     * Resolves a list of User UUIDs to their display names.
     */
    async resolveUsers(uuids: string[]): Promise<Record<string, string>> {
        if (uuids.length === 0) {
            return {};
        }

        const users = await this.userRepository.find({
            where: { uuid: In(uuids) },
            select: {
                uuid: true,
                name: true,
            },
        });

        const result: Record<string, string> = {};
        for (const user of users) {
            result[user.uuid] = user.name;
        }

        return result;
    }
}

/**
 * The first character of the local part and the domain of an email address,
 * e.g. "d•••••@ethz.ch" for "david@ethz.ch".
 */
export const maskEmail = (email: string | null): string | null => {
    if (email === null) return null;
    const at = email.lastIndexOf('@');
    if (at <= 0) return null;
    return `${email.charAt(0)}•••••${email.slice(at)}`;
};
