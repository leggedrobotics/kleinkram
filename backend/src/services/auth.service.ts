import { AuthFlowException } from '@/types/auth-flow-exception';
import { USER_DISABLED_MESSAGE } from '@/types/user-disabled.exception';
import {
    AffiliationGroupService,
    externalUsersAllowed,
    isInternalLogin,
    isLoginAllowedToSignIn,
    LoginIdentity,
} from '@kleinkram/backend-common';
import { AccountEntity } from '@kleinkram/backend-common/entities/auth/account.entity';
import { UserEntity } from '@kleinkram/backend-common/entities/user/user.entity';
import {
    AccessGroupConfig,
    Providers,
    SignInFailureReason,
    UserRole,
} from '@kleinkram/shared';
import { Injectable, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import logger from '../logger';

async function syncAffiliationAndReturn(
    affiliationGroupService: AffiliationGroupService,
    config: AccessGroupConfig,
    user: UserEntity,
    login: LoginIdentity,
): Promise<UserEntity> {
    await affiliationGroupService.addToAffiliationGroups(config, user, login);
    return user;
}

/**
 * The `hd` claim of a Google profile, from the userinfo response the
 * server fetched itself. Only accounts managed by a Google Workspace or
 * Cloud Identity organization have it.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const hostedDomainOf = (json: any): string | null => {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
    const hd: unknown = json?.hd;
    return typeof hd === 'string' && hd !== '' ? hd : null;
};

/** Users whose OAuth account was created by the sign-in of this request. */
const newAccounts = new WeakSet<UserEntity>();

/** Whether the sign-in that returned this user created its OAuth account. */
export const isNewAccount = (user: UserEntity): boolean =>
    newAccounts.has(user);

/** An email address as an OAuth provider reports it. */
export interface ProviderEmail {
    value: string;
    /** whether the provider confirmed that the user owns the address */
    verified?: boolean | string;
    primary?: boolean;
}

export const EXTERNAL_LOGIN_REFUSED_MESSAGE =
    'This Kleinkram instance only accepts accounts with a verified email address of an allowed domain. Contact your administrator if you think this is wrong.';

export const UNVERIFIED_EMAIL_MESSAGE =
    'Your login provider has not verified any email address of your account. Verify your email address with your provider (GitHub or Google) and try again.';

const isVerified = (email: ProviderEmail): boolean =>
    email.verified === true || email.verified === 'true';

export const EMAIL_CHANGED_DURING_LOGIN_MESSAGE =
    'The email address of your Kleinkram account changed while you were signing in. Sign in again.';

export const STORED_EMAIL_UNVERIFIED_MESSAGE =
    'Your login provider has not verified the email address of your Kleinkram account. Verify it with your provider (GitHub or Google) and try again, or contact your administrator if you no longer use that address.';

const isVerifiedBy = (emails: ProviderEmail[], address: string): boolean =>
    emails.some(
        (email) =>
            isVerified(email) &&
            email.value.toLowerCase() === address.toLowerCase(),
    );

/**
 * The email address to use for a login.
 *
 * Only addresses the provider verified count: the email decides the
 * affiliation groups and which existing user the login is linked to, so an
 * address the user only claims must not be enough. The primary verified
 * address wins, otherwise the first verified one. With
 * `allow_external_users: false` the login must also match an entry of
 * `emails` (its domain and, where the entry requires one, the Google hosted
 * domain). `undefined` if no address qualifies.
 *
 * @param config the access group config
 * @param emails the addresses the provider reported
 * @param googleHostedDomain the `hd` claim of a Google login
 */
export const selectLoginEmail = (
    config: AccessGroupConfig,
    emails: ProviderEmail[],
    googleHostedDomain: string | null = null,
): string | undefined => {
    const verifiedByPrimary = [
        ...emails.filter((email) => email.primary === true),
        ...emails.filter((email) => email.primary !== true),
    ].filter((email) => isVerified(email));
    if (externalUsersAllowed(config)) return verifiedByPrimary[0]?.value;
    return verifiedByPrimary.find((email) =>
        isInternalLogin(config, { email: email.value, googleHostedDomain }),
    )?.value;
};

@Injectable()
export class AuthService implements OnModuleInit {
    private readonly config: AccessGroupConfig;

    constructor(
        @InjectRepository(AccountEntity)
        private accountRepository: Repository<AccountEntity>,
        @InjectRepository(UserEntity)
        private userRepository: Repository<UserEntity>,
        private affiliationGroupService: AffiliationGroupService,
        private configService: ConfigService,
    ) {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        const config = this.configService.get('accessConfig');
        if (config === undefined) throw new Error('Access config not found');
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        this.config = config;
    }

    async onModuleInit(): Promise<void> {
        await this.affiliationGroupService.syncAccessGroups(
            this.config,
            this.userRepository,
        );
        await this.affiliationGroupService.createPublicAccessGroup();
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async validateAndCreateUserByGitHub(profile: any): Promise<UserEntity> {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        const { id, emails, displayName, photos } = profile;
        return this.validateAndCreateUser(Providers.GITHUB, {
            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
            oauthID: id,
            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
            emails: emails ?? [],
            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
            username: displayName,
            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
            picture: photos?.[0]?.value ?? '',
            hostedDomain: null,
        });
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async validateAndCreateUserByFakeOAuth(profile: any): Promise<UserEntity> {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        const { id, email, displayName, photo } = profile;
        return this.validateAndCreateUser(Providers.FakeOAuth, {
            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
            oauthID: id,
            // the fake provider (development and tests only) has one
            // address, which counts as verified
            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
            emails: email ? [{ value: email, verified: true }] : [],
            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
            username: displayName,
            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
            picture: photo ?? '',
            // fake users can carry an `hd` like Google accounts of a
            // Workspace organization
            hostedDomain: hostedDomainOf(profile),
        });
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async validateAndCreateUserByGoogle(profile: any): Promise<UserEntity> {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        const { id, emails, displayName, photos } = profile;
        return this.validateAndCreateUser(Providers.GOOGLE, {
            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
            oauthID: id,
            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
            emails: emails ?? [],
            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
            username: displayName,
            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
            picture: photos?.[0]?.value ?? '',
            // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
            hostedDomain: hostedDomainOf(profile?._json),
        });
    }

    /**
     * Signs in the user of an OAuth account, creating the user on the first
     * login. Only users with an email the provider verified get in; with
     * `allow_external_users: false` in the access config, the login must
     * also match an entry of `emails`.
     */
    private async validateAndCreateUser(
        provider: Providers,
        profile: {
            oauthID: string;
            emails: ProviderEmail[];
            username: string;
            picture: string;
            hostedDomain: string | null;
        },
    ): Promise<UserEntity> {
        const account = await this.accountRepository.findOne({
            where: { oauthID: profile.oauthID, provider },
            relations: {
                user: true,
            },
        });

        if (account !== null && account.user === undefined) {
            logger.error('Account exists but has no linked user!');
            throw new AuthFlowException(
                'Account exists but has no linked user!',
                { reason: SignInFailureReason.OTHER, subject: profile.oauthID },
            );
        }

        // the session checks and the sync of the affiliation groups read the
        // stored hosted domain; a changed one is cleared before the login
        // can be refused, which only ever takes access away, and the new
        // one is stored once the login passed
        const hostedDomainChanged =
            account !== null && account.hostedDomain !== profile.hostedDomain;
        if (hostedDomainChanged && account.hostedDomain !== null) {
            await this.accountRepository.update(
                { uuid: account.uuid },
                { hostedDomain: null },
            );
        }

        const email = selectLoginEmail(
            this.config,
            profile.emails,
            profile.hostedDomain,
        );
        if (email === undefined) {
            const attempt = {
                email: profile.emails[0]?.value,
                subject: profile.oauthID,
                userUuid: account?.user?.uuid,
            };
            if (externalUsersAllowed(this.config)) {
                if (profile.emails.length === 0) {
                    throw new AuthFlowException(
                        'The login provider did not share an email address.',
                        { reason: SignInFailureReason.NO_EMAIL, ...attempt },
                    );
                }
                logger.info(
                    `Refused ${provider} login of account ${profile.oauthID}: no verified email`,
                );
                throw new AuthFlowException(UNVERIFIED_EMAIL_MESSAGE, {
                    reason: SignInFailureReason.EMAIL_NOT_VERIFIED,
                    ...attempt,
                });
            }
            logger.info(
                `Refused ${provider} login of account ${profile.oauthID}: no verified email on an allowed domain`,
            );
            throw new AuthFlowException(EXTERNAL_LOGIN_REFUSED_MESSAGE, {
                reason: SignInFailureReason.DOMAIN_NOT_ALLOWED,
                ...attempt,
            });
        }

        if (account?.user !== undefined) {
            return this.signInExistingUser(
                provider,
                account,
                account.user,
                profile,
                hostedDomainChanged,
                email,
            );
        }

        return this.create(
            profile.oauthID,
            provider,
            email,
            profile.username,
            profile.picture,
            profile.hostedDomain,
        );
    }

    /**
     * The stored email of an existing user decides the login, not the
     * address selected from the provider. The share lock keeps an admin's
     * email change from committing between the checks and the group sync.
     */
    private async signInExistingUser(
        provider: Providers,
        account: AccountEntity,
        user: UserEntity,
        profile: { emails: ProviderEmail[]; hostedDomain: string | null },
        hostedDomainChanged: boolean,
        selectedEmail: string,
    ): Promise<UserEntity> {
        return this.userRepository.manager.transaction(async (manager) => {
            const stored = await manager.findOne(UserEntity, {
                where: { uuid: user.uuid },
                select: { uuid: true, email: true, disabledAt: true },
                lock: { mode: 'pessimistic_read' },
            });
            if (stored?.disabledAt) {
                logger.info(
                    `Refused ${provider} login of user ${user.uuid}: disabled`,
                );
                throw new AuthFlowException(USER_DISABLED_MESSAGE, {
                    reason: SignInFailureReason.USER_DISABLED,
                    email: stored.email,
                    subject: account.oauthID,
                    userUuid: user.uuid,
                });
            }
            // the email stored for the user must be allowed as well: it is
            // the one checked when the session is refreshed
            if (
                !externalUsersAllowed(this.config) &&
                !isInternalLogin(this.config, {
                    email: stored?.email,
                    googleHostedDomain: profile.hostedDomain,
                })
            ) {
                logger.info(
                    `Refused ${provider} login of user ${user.uuid}: email not on an allowed domain`,
                );
                throw new AuthFlowException(EXTERNAL_LOGIN_REFUSED_MESSAGE, {
                    reason: SignInFailureReason.DOMAIN_NOT_ALLOWED,
                    email: stored?.email,
                    subject: account.oauthID,
                    userUuid: user.uuid,
                });
            }
            // the stored email keeps deciding the affiliation groups (also
            // on every start), so the provider must still vouch for it
            if (
                stored?.email !== undefined &&
                !isVerifiedBy(profile.emails, stored.email)
            ) {
                logger.info(
                    `Refused ${provider} login of user ${user.uuid}: stored email not verified by the provider`,
                );
                throw new AuthFlowException(STORED_EMAIL_UNVERIFIED_MESSAGE, {
                    reason: SignInFailureReason.STORED_EMAIL_NOT_VERIFIED,
                    email: stored.email,
                    subject: account.oauthID,
                    userUuid: user.uuid,
                });
            }
            if (hostedDomainChanged && profile.hostedDomain !== null) {
                await manager.update(
                    AccountEntity,
                    { uuid: account.uuid },
                    { hostedDomain: profile.hostedDomain },
                );
            }
            const groupEmail = stored?.email ?? selectedEmail;
            await this.affiliationGroupService.addToAffiliationGroups(
                this.config,
                user,
                { email: groupEmail, googleHostedDomain: profile.hostedDomain },
                manager,
            );
            // the session created next checks that this is still the email
            user.email = groupEmail;
            return user;
        });
    }

    /**
     * Create a new account and user with the given information.
     *
     * If the user already exists, but has no linked account, the account will be linked to the existing user.
     * If the user exists and has a linked account, this method throws an error.
     *
     * @param oauthID The ID provided by the OAuth provider
     * @param provider The OAuth provider (e.g. 'google')
     * @param email The email address of the user
     * @param username The name of the user
     * @param picture The URL of the user's profile picture
     * @param hostedDomain The `hd` claim of a Google login
     */
    async create(
        oauthID: string,
        provider: Providers,
        email: string,
        username: string,
        picture: string,
        hostedDomain: string | null = null,
    ): Promise<UserEntity> {
        return createNewUser(
            this.config,
            this.userRepository,
            this.accountRepository,
            this.affiliationGroupService,
            {
                oauthID,
                provider,
                email,
                username,
                picture,
                hostedDomain,
            },
        );
    }
}

/**
 * Create access groups from the access group config.
 *
 * @param config
 * @param userRepository
 * @param accountRepository
 * @param affiliationGroupService
 * @param options
 */
export const createNewUser = async (
    config: AccessGroupConfig,
    userRepository: Repository<UserEntity>,
    accountRepository: Repository<AccountEntity>,
    affiliationGroupService: AffiliationGroupService,
    options: {
        oauthID: string;
        provider: Providers;
        email: string;
        username: string;
        picture: string;
        /** the `hd` claim of a Google login */
        hostedDomain?: string | null;
    },
): Promise<UserEntity> => {
    const login: LoginIdentity = {
        email: options.email,
        googleHostedDomain: options.hostedDomain ?? null,
    };
    if (!isLoginAllowedToSignIn(config, login)) {
        throw new AuthFlowException(EXTERNAL_LOGIN_REFUSED_MESSAGE, {
            reason: SignInFailureReason.DOMAIN_NOT_ALLOWED,
            email: options.email,
            subject: options.oauthID,
        });
    }

    const existingUser = await userRepository.findOne({
        where: { email: options.email },
        relations: {
            account: true,
        },
    });

    if (existingUser?.disabledAt) {
        throw new AuthFlowException(USER_DISABLED_MESSAGE, {
            reason: SignInFailureReason.USER_DISABLED,
            email: options.email,
            subject: options.oauthID,
            userUuid: existingUser.uuid,
        });
    }

    // assert that we don't have a user with the same email but a different provider
    if (!!existingUser && existingUser.account) {
        throw new AuthFlowException(
            'User already exists and has a linked account! Please use a different OAuth provider.',
            {
                reason: SignInFailureReason.ACCOUNT_LINKED_ELSEWHERE,
                email: options.email,
                subject: options.oauthID,
                userUuid: existingUser.uuid,
            },
        );
    }

    const account: AccountEntity = accountRepository.create({
        oauthID: options.oauthID,
        provider: options.provider,
        hostedDomain: login.googleHostedDomain ?? null,
    });

    // if the user exists but has no linked account
    if (!!existingUser && !existingUser.account) {
        logger.info(
            `Linking account ${account.uuid} to existing user ${existingUser.uuid}`,
        );
        account.user = existingUser;
        existingUser.email = options.email;
        await accountRepository.save(account);
        await syncAffiliationAndReturn(
            affiliationGroupService,
            config,
            existingUser,
            login,
        );
        newAccounts.add(existingUser);
        return existingUser;
    }

    /////////////////////////////////////////////////////////
    // Create New User and Link Account
    /////////////////////////////////////////////////////////

    logger.debug(`Creating new user with email ${options.email}`);

    let user: UserEntity = userRepository.create({
        email: options.email,
        name: options.username,
        role: UserRole.USER,
        avatarUrl: options.picture || '',
    });

    user.account = await accountRepository.save(account);
    user = await userRepository.save(user);
    user = await userRepository.findOneOrFail({
        where: { uuid: user.uuid },
        relations: {
            memberships: true,
        },
        select: {
            uuid: true,
            name: true,
            email: true,
            role: true,
            avatarUrl: true,
        },
    });

    /////////////////////////////////////////////////////////
    // Create and Link Access Groups
    /////////////////////////////////////////////////////////

    await affiliationGroupService.createPrimaryGroup(user);

    await affiliationGroupService.addToAffiliationGroups(config, user, login);

    const created = await userRepository.findOneOrFail({
        where: { uuid: user.uuid },
        relations: {
            memberships: true,
        },
        select: {
            uuid: true,
            name: true,
            email: true,
            role: true,
            avatarUrl: true,
        },
    });
    newAccounts.add(created);
    return created;
};
