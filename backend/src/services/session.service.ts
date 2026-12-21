import { SessionDto } from '@kleinkram/api-dto';
import {
    externalUsersAllowed,
    isInternalLogin,
} from '@kleinkram/backend-common';
import { SessionEntity } from '@kleinkram/backend-common/entities/auth/session.entity';
import { UserEntity } from '@kleinkram/backend-common/entities/user/user.entity';
import { AccessGroupConfig, CookieNames, SessionKind } from '@kleinkram/shared';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { isUUID } from 'class-validator';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { EntityManager, IsNull, Not, Repository } from 'typeorm';
import logger from '../logger';
import { AuthAuditService } from './auth-audit.service';
import { signingKey } from './signing-keys';

const DAY_MS = 24 * 60 * 60 * 1000;

/** How long a session lasts: without use (idle) and at most (absolute). */
export const SESSION_LIFETIMES: Record<
    SessionKind,
    { idleMs: number; absoluteMs: number }
> = {
    [SessionKind.WEB]: { idleMs: 7 * DAY_MS, absoluteMs: 30 * DAY_MS },
    [SessionKind.CLI]: { idleMs: 30 * DAY_MS, absoluteMs: 90 * DAY_MS },
};

/** Lifetime of an access token. */
export const ACCESS_TOKEN_LIFETIME = '30m';

/**
 * How long the previous refresh token keeps working after a rotation.
 * Covers parallel refreshes (several tabs, several `klein` processes) and a
 * response lost on the network; they get the current token instead.
 */
export const ROTATION_GRACE_MS = 60 * 1000;

/** CLI versions before this one cannot store a rotated refresh token. */
const FIRST_ROTATING_CLI_VERSION: [number, number, number] = [0, 67, 0];

/** Ended sessions are deleted after this time. */
const KEEP_ENDED_SESSIONS_MS = 30 * DAY_MS;

const TOKEN_PREFIX = 'ks1';

export type SessionRevokeReason = 'logout' | 'user' | 'admin' | 'reuse';

export interface SessionClient {
    kind: SessionKind;
    name?: string | undefined;
    platform?: string | undefined;
    clientVersion?: string | undefined;
    ip?: string | null | undefined;
}

export interface SessionTokens {
    [CookieNames.AUTH_TOKEN]: string;
    [CookieNames.REFRESH_TOKEN]: string;
}

export interface RefreshResult {
    session: SessionEntity;
    tokens: SessionTokens;
    /** whether a new refresh token was issued */
    rotated: boolean;
}

export class InvalidSessionError extends Error {
    constructor(
        message: string,
        /** Set when the session's user is disabled. */
        readonly userDisabled = false,
    ) {
        super(message);
    }
}

/** Payload of an access token. `sid` is missing in tokens from before sessions. */
export interface AccessTokenPayload {
    uuid: string;
    sid?: string;
}

const parseVersion = (version: string | undefined): number[] | undefined => {
    const match = version?.match(/^(\d+)\.(\d+)\.(\d+)/);
    return match ? match.slice(1, 4).map(Number) : undefined;
};

const isOlderThan = (
    version: number[],
    other: [number, number, number],
): boolean => {
    for (let index = 0; index < 3; index++) {
        const a = version[index] ?? 0;
        const b = other[index];
        if (a !== b) return a < b;
    }
    return false;
};

/**
 * Whether a client stores rotated refresh tokens: the web app always (it is a
 * cookie), the CLI from 0.67 on.
 */
const supportsRotation = (
    kind: SessionKind,
    clientVersion: string | undefined,
): boolean => {
    if (kind !== SessionKind.CLI) return true;
    const version = parseVersion(clientVersion);
    return (
        version !== undefined &&
        !isOlderThan(version, FIRST_ROTATING_CLI_VERSION)
    );
};

/** When the session ends if nobody uses it: idle or absolute limit. */
export const sessionEndsAt = (session: SessionEntity): Date => {
    const idleEnd =
        session.lastUsedAt.getTime() + SESSION_LIFETIMES[session.kind].idleMs;
    return new Date(Math.min(idleEnd, session.expiresAt.getTime()));
};

export const isSessionActive = (
    session: SessionEntity,
    now = new Date(),
): boolean =>
    (session.revokedAt === null || session.revokedAt === undefined) &&
    now < sessionEndsAt(session);

/**
 * A short description of the browser from its User-Agent, e.g.
 * `{ name: 'Firefox', platform: 'Linux' }`. Only shown to the user, never
 * used for decisions.
 */
export const describeBrowser = (
    userAgent: string | undefined,
): { name?: string; platform?: string } => {
    if (!userAgent) return {};
    const browsers: [RegExp, string][] = [
        [/Edg\//, 'Edge'],
        [/OPR\//, 'Opera'],
        [/Firefox\//, 'Firefox'],
        [/Chrome\//, 'Chrome'],
        [/Safari\//, 'Safari'],
    ];
    const platforms: [RegExp, string][] = [
        [/Android/, 'Android'],
        [/iPhone|iPad/, 'iOS'],
        [/Windows/, 'Windows'],
        [/Mac OS X|Macintosh/, 'macOS'],
        [/Linux/, 'Linux'],
    ];
    const name = browsers.find(([pattern]) => pattern.test(userAgent))?.[1];
    const platform = platforms.find(([pattern]) =>
        pattern.test(userAgent),
    )?.[1];
    return { name, platform };
};

/**
 * Login sessions for the web app and the CLI.
 *
 * Refresh tokens look like `ks1.<session>.<generation>.<mac>`, where `mac`
 * is an HMAC over session, generation and the session's secret. Nothing
 * secret about a token is stored, yet the server can compute the current
 * token of a session again, which lets parallel refreshes within the grace
 * period agree on one new token instead of being taken for theft.
 *
 * Presenting a refresh token older than the previous one (or the previous
 * one after the grace period) means it was copied: the session ends
 * (refresh token rotation with reuse detection, RFC 9700 section 4.14).
 */
@Injectable()
export class SessionService {
    constructor(
        @InjectRepository(SessionEntity)
        private readonly sessionRepository: Repository<SessionEntity>,
        private readonly jwtService: JwtService,
        private readonly configService: ConfigService,
        private readonly authAudit: AuthAuditService,
    ) {}

    private get accessConfig(): AccessGroupConfig {
        return this.configService.getOrThrow<AccessGroupConfig>('accessConfig');
    }

    /**
     * Whether the user may still sign in (see {@link signInRefusal}). Checked
     * on refresh, so a user who no longer qualifies cannot extend a session.
     */
    async userMaySignIn(userUuid: string): Promise<boolean> {
        return (await this.signInRefusal(userUuid)) === undefined;
    }

    /**
     * Why the user may no longer sign in: an admin disabled them, or (with
     * `allow_external_users: false`) their stored email and Google hosted
     * domain no longer match an entry of `emails`.
     */
    async signInRefusal(
        userUuid: string,
    ): Promise<'disabled' | 'domain' | undefined> {
        const restricted = !externalUsersAllowed(this.accessConfig);
        const user = await this.sessionRepository.manager.findOne(UserEntity, {
            where: { uuid: userUuid },
            relations: restricted ? { account: true } : {},
            select: {
                uuid: true,
                disabledAt: true,
                email: restricted,
                account: restricted
                    ? { uuid: true, hostedDomain: true }
                    : false,
            },
        });
        if (user?.disabledAt) return 'disabled';
        if (!restricted) return undefined;
        return isInternalLogin(this.accessConfig, {
            email: user?.email,
            googleHostedDomain: user?.account?.hostedDomain ?? null,
        })
            ? undefined
            : 'domain';
    }

    async isUserDisabled(userUuid: string): Promise<boolean> {
        const user = await this.sessionRepository.manager.findOne(UserEntity, {
            where: { uuid: userUuid },
            select: { uuid: true, disabledAt: true },
        });
        return !!user?.disabledAt;
    }

    async create(
        user: Pick<UserEntity, 'uuid'>,
        client: SessionClient,
        manager: EntityManager = this.sessionRepository.manager,
    ): Promise<{ session: SessionEntity; tokens: SessionTokens }> {
        const sessions = manager.getRepository(SessionEntity);
        const now = new Date();
        const secret = randomBytes(32).toString('base64url');
        const session = await sessions.save(
            sessions.create({
                userUuid: user.uuid,
                kind: client.kind,
                name: client.name?.slice(0, 255) ?? null,
                platform: client.platform?.slice(0, 255) ?? null,
                clientVersion: client.clientVersion?.slice(0, 64) ?? null,
                lastUsedAt: now,
                lastUsedIp: client.ip ?? null,
                expiresAt: new Date(
                    now.getTime() + SESSION_LIFETIMES[client.kind].absoluteMs,
                ),
                generation: 0,
                rotating: supportsRotation(client.kind, client.clientVersion),
                secret,
            }),
        );
        return { session, tokens: this.issueTokens(session, secret) };
    }

    /**
     * Starts a session for a login the user approved at `approvedAt`, unless
     * an admin signed the user out at or after that time.
     *
     * The share lock on the user waits for an admin sign-out in progress,
     * which holds the row lock while it ends the user's sessions; so either
     * this sees its time or the sign-out ends the session started here.
     *
     * @returns null if the user no longer exists or was signed out since
     */
    async createForApproval(
        userUuid: string,
        approvedAt: Date,
        client: SessionClient,
    ): Promise<{
        user: UserEntity;
        session: SessionEntity;
        tokens: SessionTokens;
    } | null> {
        return this.sessionRepository.manager.transaction(async (manager) => {
            const user = await manager.findOne(UserEntity, {
                where: { uuid: userUuid },
                select: {
                    uuid: true,
                    name: true,
                    sessionsRevokedAt: true,
                    disabledAt: true,
                },
                lock: { mode: 'pessimistic_read' },
            });
            if (user === null || user.disabledAt) return null;
            if (
                user.sessionsRevokedAt &&
                approvedAt <= user.sessionsRevokedAt
            ) {
                return null;
            }
            return { user, ...(await this.create(user, client, manager)) };
        });
    }

    /**
     * Ends a session just created by a login if the user's email changed
     * since the login checked it, or an admin disabled the user meanwhile.
     * The share lock waits for an email change or a disabling in progress,
     * whose session revocation may not have seen this session.
     *
     * @returns why the session was ended, or undefined if it stays
     */
    async confirmLogin(
        session: SessionEntity,
        checkedEmail: string | undefined,
    ): Promise<'email_changed' | 'disabled' | undefined> {
        return this.sessionRepository.manager.transaction(async (manager) => {
            const user = await manager.findOne(UserEntity, {
                where: { uuid: session.userUuid },
                select: { uuid: true, email: true, disabledAt: true },
                lock: { mode: 'pessimistic_read' },
            });
            let refusal: 'disabled' | 'email_changed' | undefined;
            if (user?.disabledAt) refusal = 'disabled';
            else if (user?.email !== checkedEmail) refusal = 'email_changed';
            if (refusal === undefined) return;
            await manager
                .getRepository(SessionEntity)
                .update(
                    { uuid: session.uuid },
                    { revokedAt: new Date(), revokedReason: 'admin' },
                );
            return refusal;
        });
    }

    /**
     * Exchanges a refresh token for a new access token (and, where the
     * client supports it, a new refresh token).
     *
     * @param refreshToken - the presented refresh token
     * @param clientVersion - the `kleinkram-client-version` header, if any
     * @param ip - the client address, if known
     * @throws InvalidSessionError when the token is invalid or the session ended
     */
    async refresh(
        refreshToken: string,
        clientVersion: string | undefined,
        ip: string | null = null,
    ): Promise<RefreshResult> {
        const parsed = this.parseRefreshToken(refreshToken);
        if (!parsed) throw new InvalidSessionError('Malformed refresh token');

        const session = await this.findWithSecret(parsed.sessionUuid);
        if (!session) throw new InvalidSessionError('Unknown session');
        if (!this.macMatches(session, parsed.generation, parsed.mac)) {
            throw new InvalidSessionError('Invalid refresh token');
        }
        // before the session check: disabling ends the session, and the
        // client is told why
        const refusal = await this.signInRefusal(session.userUuid);
        if (refusal === 'disabled') {
            throw new InvalidSessionError('User is disabled', true);
        }
        if (!isSessionActive(session)) {
            throw new InvalidSessionError('Session ended');
        }
        if (refusal !== undefined) {
            throw new InvalidSessionError('User may no longer sign in');
        }

        const now = new Date();
        const current = session.generation;
        const clientRotates = supportsRotation(session.kind, clientVersion);

        // a client that turns out to store rotated tokens switches the
        // session to rotation for good; there is no way back
        if (!session.rotating && clientRotates) {
            await this.sessionRepository.update(
                { uuid: session.uuid },
                { rotating: true },
            );
            session.rotating = true;
        }

        if (parsed.generation === current) {
            // An old CLI (before 0.67) keeps its refresh token and drops a
            // new one. If it shares `~/.kleinkram.json` with a newer CLI,
            // rotating for it would leave the file on an old generation and
            // the next refresh would count as reuse. So it only gets a new
            // access token. Reuse detection still works: the newer CLI
            // rotates on its next refresh, after which the old token is
            // stale. Claiming an old version gains a thief nothing beyond
            // what the current token already allows.
            if (!session.rotating || !clientRotates) {
                await this.touch(session, now, ip);
                return {
                    session,
                    tokens: this.issueTokens(session, session.secret),
                    rotated: false,
                };
            }
            // several refreshes in quick succession (parallel requests, a
            // second tab) stay on one generation: rotating again within the
            // grace period would turn a still delayed request with the
            // previous token into "reuse" and end a legitimate session
            if (this.rotatedRecently(session, now)) {
                await this.touch(session, now, ip);
                return {
                    session,
                    tokens: this.issueTokens(session, session.secret),
                    rotated: true,
                };
            }
            // only one of several parallel requests wins the rotation; the
            // others continue below as "previous token within grace"
            const result = await this.sessionRepository.update(
                { uuid: session.uuid, generation: current },
                {
                    generation: current + 1,
                    rotatedAt: now,
                    lastUsedAt: now,
                    lastUsedIp: ip,
                },
            );
            if (result.affected === 1) {
                session.generation = current + 1;
                session.rotatedAt = now;
                session.lastUsedAt = now;
                session.lastUsedIp = ip;
                return {
                    session,
                    tokens: this.issueTokens(session, session.secret),
                    rotated: true,
                };
            }
            const reloaded = await this.findWithSecret(session.uuid);
            if (!reloaded) throw new InvalidSessionError('Unknown session');
            return this.withinGrace(reloaded, parsed.generation, now, ip);
        }

        return this.withinGrace(session, parsed.generation, now, ip);
    }

    /**
     * Ends the session a refresh token belongs to (logout).
     *
     * @returns the session that ended, or null if the token named no active one
     */
    async revokeByRefreshToken(
        refreshToken: string,
    ): Promise<Pick<SessionEntity, 'uuid' | 'userUuid'> | null> {
        const parsed = this.parseRefreshToken(refreshToken);
        if (!parsed) return null;
        const session = await this.findWithSecret(parsed.sessionUuid);
        if (!session) return null;
        if (!this.macMatches(session, parsed.generation, parsed.mac)) {
            return null;
        }
        return (await this.revoke(session.uuid, 'logout')) ? session : null;
    }

    async revoke(
        sessionUuid: string,
        reason: SessionRevokeReason,
        userUuid?: string,
    ): Promise<boolean> {
        const result = await this.sessionRepository.update(
            {
                uuid: sessionUuid,
                revokedAt: IsNull(),
                ...(userUuid === undefined ? {} : { userUuid }),
            },
            { revokedAt: new Date(), revokedReason: reason },
        );
        return (result.affected ?? 0) > 0;
    }

    /**
     * Ends all sessions of a user, except `keepSessionUuid` if given.
     *
     * An admin sign-out also stores its time on the user, which keeps CLI
     * logins approved before it from starting a session later (see
     * `createForApproval`). Run it in a transaction, so the row lock taken
     * by that update covers the session update too.
     */
    async revokeAllOfUser(
        userUuid: string,
        reason: SessionRevokeReason,
        keepSessionUuid?: string,
        manager: EntityManager = this.sessionRepository.manager,
    ): Promise<number> {
        const now = new Date();
        if (reason === 'admin') {
            await manager
                .getRepository(UserEntity)
                .update({ uuid: userUuid }, { sessionsRevokedAt: now });
        }
        const result = await manager.getRepository(SessionEntity).update(
            {
                userUuid,
                revokedAt: IsNull(),
                ...(keepSessionUuid === undefined
                    ? {}
                    : { uuid: Not(keepSessionUuid) }),
            },
            { revokedAt: now, revokedReason: reason },
        );
        return result.affected ?? 0;
    }

    async listActive(
        userUuid: string,
        currentSessionUuid: string | undefined,
    ): Promise<SessionDto[]> {
        const sessions = await this.sessionRepository.find({
            where: { userUuid, revokedAt: IsNull() },
            order: { lastUsedAt: 'DESC' },
        });
        const now = new Date();
        return sessions
            .filter((session) => isSessionActive(session, now))
            .map((session) => ({
                uuid: session.uuid,
                kind: session.kind,
                name: session.name ?? undefined,
                platform: session.platform ?? undefined,
                clientVersion: session.clientVersion ?? undefined,
                createdAt: session.createdAt,
                lastUsedAt: session.lastUsedAt,
                lastUsedIp: session.lastUsedIp ?? undefined,
                expiresAt: sessionEndsAt(session),
                current: session.uuid === currentSessionUuid,
            }));
    }

    /**
     * The session an access token names, with its user, if it is still
     * active. Used on every request, so it is a single query.
     */
    async findActiveForAccessToken(
        payload: AccessTokenPayload,
    ): Promise<SessionEntity | null> {
        if (payload.sid === undefined) return null;
        const restricted = !externalUsersAllowed(this.accessConfig);
        const session = await this.sessionRepository.findOne({
            where: { uuid: payload.sid, revokedAt: IsNull() },
            // the email and the account only when they have to be checked
            // (see below)
            relations: { user: restricted ? { account: true } : true },
            select: {
                uuid: true,
                kind: true,
                userUuid: true,
                lastUsedAt: true,
                expiresAt: true,
                revokedAt: true,
                user: {
                    uuid: true,
                    role: true,
                    name: true,
                    disabledAt: true,
                    email: restricted,
                    account: restricted
                        ? { uuid: true, hostedDomain: true }
                        : false,
                },
            },
        });
        if (session?.userUuid !== payload.uuid) return null;
        if (session.user?.disabledAt) return null;
        // with `allow_external_users: false`, access tokens of users who no
        // longer qualify stop working at once, not only at the next refresh
        if (
            restricted &&
            !isInternalLogin(this.accessConfig, {
                email: session.user?.email,
                googleHostedDomain: session.user?.account?.hostedDomain ?? null,
            })
        ) {
            return null;
        }
        return isSessionActive(session) ? session : null;
    }

    /**
     * Deletes sessions that ended more than 30 days ago: revoked, past their
     * absolute end, or unused for longer than their idle limit.
     */
    @Cron(CronExpression.EVERY_DAY_AT_3AM)
    async deleteEndedSessions(): Promise<void> {
        const cutoff = Date.now() - KEEP_ENDED_SESSIONS_MS;
        const query = this.sessionRepository
            .createQueryBuilder()
            .delete()
            .where('"revokedAt" < :cutoff', { cutoff: new Date(cutoff) })
            .orWhere('"expiresAt" < :cutoff', { cutoff: new Date(cutoff) });
        for (const kind of Object.values(SessionKind)) {
            query.orWhere(
                `(kind = :kind${kind} AND "lastUsedAt" < :idleCutoff${kind})`,
                {
                    [`kind${kind}`]: kind,
                    [`idleCutoff${kind}`]: new Date(
                        cutoff - SESSION_LIFETIMES[kind].idleMs,
                    ),
                },
            );
        }
        const result = await query.execute();
        const count = result.affected ?? 0;
        if (count > 0) logger.info(`Deleted ${String(count)} ended sessions`);
    }

    private async withinGrace(
        session: SessionEntity,
        presented: number,
        now: Date,
        ip: string | null,
    ): Promise<RefreshResult> {
        const inGrace =
            presented === session.generation - 1 &&
            this.rotatedRecently(session, now);

        if (!inGrace) {
            if (await this.revoke(session.uuid, 'reuse')) {
                await this.authAudit.recordSessionRevoked(
                    null,
                    session.userUuid,
                    session.uuid,
                    'reuse',
                    { ip },
                );
            }
            logger.warn(
                `Refresh token reuse for session ${session.uuid}: session revoked`,
            );
            throw new InvalidSessionError('Refresh token was already used');
        }

        await this.touch(session, now, ip);
        return {
            session,
            tokens: this.issueTokens(session, session.secret),
            rotated: true,
        };
    }

    private rotatedRecently(session: SessionEntity, now: Date): boolean {
        return (
            session.rotatedAt !== null &&
            session.rotatedAt !== undefined &&
            now.getTime() - session.rotatedAt.getTime() <= ROTATION_GRACE_MS
        );
    }

    private async touch(
        session: SessionEntity,
        now: Date,
        ip: string | null,
    ): Promise<void> {
        session.lastUsedAt = now;
        session.lastUsedIp = ip;
        await this.sessionRepository.update(
            { uuid: session.uuid },
            { lastUsedAt: now, lastUsedIp: ip },
        );
    }

    private async findWithSecret(
        sessionUuid: string,
    ): Promise<SessionEntity | null> {
        return this.sessionRepository
            .createQueryBuilder('session')
            .addSelect('session.secret')
            .where('session.uuid = :uuid', { uuid: sessionUuid })
            .getOne();
    }

    private issueTokens(session: SessionEntity, secret: string): SessionTokens {
        const payload: AccessTokenPayload = {
            uuid: session.userUuid,
            sid: session.uuid,
        };
        return {
            [CookieNames.AUTH_TOKEN]: this.jwtService.sign(payload, {
                expiresIn: ACCESS_TOKEN_LIFETIME,
            }),
            [CookieNames.REFRESH_TOKEN]: [
                TOKEN_PREFIX,
                session.uuid,
                String(session.generation),
                this.mac(session.uuid, session.generation, secret),
            ].join('.'),
        };
    }

    private mac(sessionUuid: string, generation: number, secret: string) {
        return createHmac('sha256', signingKey('refresh-token'))
            .update(`${sessionUuid}.${String(generation)}.${secret}`)
            .digest('base64url');
    }

    private macMatches(
        session: SessionEntity,
        generation: number,
        mac: string,
    ): boolean {
        const expected = Buffer.from(
            this.mac(session.uuid, generation, session.secret),
        );
        const given = Buffer.from(mac);
        return (
            expected.length === given.length && timingSafeEqual(expected, given)
        );
    }

    private parseRefreshToken(
        token: string,
    ): { sessionUuid: string; generation: number; mac: string } | undefined {
        const parts = token.split('.');
        if (parts.length !== 4 || parts[0] !== TOKEN_PREFIX) return undefined;
        const [, sessionUuid, generationText, mac] = parts as [
            string,
            string,
            string,
            string,
        ];
        // anything else would reach Postgres and fail there ("invalid input
        // syntax for type uuid"); a malformed token is simply not ours
        if (!isUUID(sessionUuid)) return undefined;
        if (!/^\d{1,9}$/.test(generationText)) return undefined;
        return {
            sessionUuid,
            generation: Number(generationText),
            mac,
        };
    }
}

/** Whether a refresh token has the format of a session refresh token. */
export const isSessionRefreshToken = (token: string): boolean =>
    token.startsWith(`${TOKEN_PREFIX}.`);
