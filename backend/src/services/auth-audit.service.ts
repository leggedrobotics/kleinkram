import logger from '@/logger';
import { clientIp } from '@/routing/client-ip';
import { AuthFlowException } from '@/types/auth-flow-exception';
import { SignInEventDto } from '@kleinkram/api-dto';
import { AuthEventEntity } from '@kleinkram/backend-common/entities/auth/auth-event.entity';
import {
    AuthEventType,
    Providers,
    SessionKind,
    SignInFailureReason,
} from '@kleinkram/shared';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Request } from 'express';
import { MoreThan, Repository } from 'typeorm';

const DAY_MS = 24 * 60 * 60 * 1000;

/** How far back a device counts as known. */
const KNOWN_DEVICE_WINDOW_MS = 90 * DAY_MS;

/** How far back a user sees their own sign-ins. */
const OWN_EVENTS_WINDOW_MS = 30 * DAY_MS;

const MAX_USER_AGENT_LENGTH = 512;

/** Errors passport-oauth2 raises when talking to the provider fails. */
const PROVIDER_ERRORS = new Set([
    'TokenError',
    'InternalOAuthError',
    'AuthorizationError',
]);

/** Where a request came from, as the audit log records it. */
export interface RequestOrigin {
    ip: string | null;
    userAgent?: string | undefined;
}

export const originOf = (
    request: Pick<Request, 'ip' | 'headers'>,
): RequestOrigin => {
    const userAgent = request.headers['user-agent'];
    return {
        ip: clientIp(request),
        userAgent:
            typeof userAgent === 'string'
                ? userAgent.slice(0, MAX_USER_AGENT_LENGTH)
                : undefined,
    };
};

/** How a sign-in happened. */
export interface SignIn {
    /** the OAuth provider, or `device-authorization` for `klein login` with a code */
    method: Providers | 'device-authorization';
    client: SessionKind;
    /** browser and platform, or the host name of a CLI; decides `newDevice` */
    device: string;
    sessionUuid: string;
    newAccount?: boolean;
    /** for device authorizations: the CLI version */
    clientVersion?: string | undefined;
}

/** A CLI login a user approved or denied. */
export interface DeviceAuthorizationDecision {
    hostname?: string | undefined;
    platform?: string | undefined;
    cliVersion?: string | undefined;
}

/** Why a sign-in failed, from the error that ended it. */
export const failureOf = (error: unknown): AuthFlowException['failure'] => {
    if (error instanceof AuthFlowException) return error.failure;
    // passport's `fail()`, e.g. the user canceled at the provider
    if (error instanceof UnauthorizedException) {
        return { reason: SignInFailureReason.PROVIDER_DENIED };
    }
    if (error instanceof Error && PROVIDER_ERRORS.has(error.name)) {
        return { reason: SignInFailureReason.PROVIDER_ERROR };
    }
    return { reason: SignInFailureReason.OTHER };
};

/**
 * Writes sign-ins, sign-outs and CLI device logins to `auth_event`.
 * Refused sign-ins that name no account or email only go to the app log.
 *
 * Writing is best effort: an audit row that cannot be stored is logged and
 * does not fail the sign-in or sign-out it describes. Token refreshes are not
 * recorded; a session's last use is on the session itself.
 */
@Injectable()
export class AuthAuditService {
    constructor(
        @InjectRepository(AuthEventEntity)
        private readonly repository: Repository<AuthEventEntity>,
    ) {}

    async recordSignIn(
        user: { uuid: string; email?: string | undefined },
        signIn: SignIn,
        origin: RequestOrigin,
    ): Promise<void> {
        await this.write(async () => {
            const newDevice = signIn.newAccount
                ? false
                : await this.isNewDevice(user.uuid, signIn.device);
            await this.save({
                type: AuthEventType.SIGN_IN_SUCCEEDED,
                actorUuid: user.uuid,
                userUuid: user.uuid,
                identity: user.email ?? null,
                details: {
                    method: signIn.method,
                    client: signIn.client,
                    device: signIn.device,
                    sessionUuid: signIn.sessionUuid,
                    newAccount: signIn.newAccount ?? false,
                    newDevice,
                    ...(signIn.clientVersion === undefined
                        ? {}
                        : { clientVersion: signIn.clientVersion }),
                    ...originDetails(origin),
                },
            });
        });
    }

    async recordSignInFailure(
        method: Providers,
        error: unknown,
        origin: RequestOrigin,
    ): Promise<void> {
        const failure = failureOf(error);
        // Without an account or email, a refusal costs the caller one or two
        // anonymous requests; only the app log takes those, so they cannot
        // grow the table or crowd the audit log.
        if (
            failure.userUuid === undefined &&
            failure.email === undefined &&
            failure.subject === undefined
        ) {
            logger.info(
                `Refused anonymous ${method} sign-in: ${failure.reason} from ${origin.ip ?? 'unknown address'}`,
                {
                    event: AuthEventType.SIGN_IN_FAILED,
                    method,
                    reason: failure.reason,
                    ...originDetails(origin),
                },
            );
            return;
        }
        await this.write(() =>
            this.save({
                type: AuthEventType.SIGN_IN_FAILED,
                actorUuid: null,
                userUuid: failure.userUuid ?? null,
                identity:
                    failure.email ??
                    (failure.subject === undefined
                        ? null
                        : `${method}:${failure.subject}`),
                details: {
                    method,
                    reason: failure.reason,
                    ...(failure.subject === undefined
                        ? {}
                        : { subject: failure.subject }),
                    ...originDetails(origin),
                },
            }),
        );
    }

    async recordSignOut(
        userUuid: string,
        sessionUuid: string,
        origin: RequestOrigin,
    ): Promise<void> {
        await this.write(() =>
            this.save({
                type: AuthEventType.SIGNED_OUT,
                actorUuid: userUuid,
                userUuid,
                details: { sessionUuid, ...originDetails(origin) },
            }),
        );
    }

    /**
     * One session ended early: by its user (`actorUuid`), or by Kleinkram
     * (`actorUuid` null) after its refresh token was used twice.
     */
    async recordSessionRevoked(
        actorUuid: string | null,
        userUuid: string,
        sessionUuid: string,
        reason: 'user' | 'reuse',
        origin?: RequestOrigin,
    ): Promise<void> {
        await this.write(() =>
            this.save({
                type: AuthEventType.SESSION_REVOKED,
                actorUuid,
                userUuid,
                details: {
                    sessionUuid,
                    reason,
                    ...(origin ? originDetails(origin) : {}),
                },
            }),
        );
    }

    /**
     * All sessions of a user ended: all others by the user, or all by an admin.
     * `apiKeyCount` is set when the personal API keys were revoked as well.
     */
    async recordSessionsRevoked(
        actorUuid: string,
        userUuid: string,
        reason: 'user' | 'admin',
        count: number,
        origin: RequestOrigin,
        apiKeyCount?: number,
    ): Promise<void> {
        await this.write(() =>
            this.save({
                type: AuthEventType.SESSIONS_REVOKED,
                actorUuid,
                userUuid,
                details: {
                    reason,
                    count,
                    ...(apiKeyCount === undefined ? {} : { apiKeyCount }),
                    ...originDetails(origin),
                },
            }),
        );
    }

    async recordDeviceAuthorization(
        type:
            | AuthEventType.DEVICE_AUTHORIZATION_APPROVED
            | AuthEventType.DEVICE_AUTHORIZATION_DENIED,
        userUuid: string,
        decision: DeviceAuthorizationDecision,
        origin: RequestOrigin,
    ): Promise<void> {
        await this.write(() =>
            this.save({
                type,
                actorUuid: userUuid,
                userUuid,
                details: {
                    ...(decision.hostname
                        ? { hostname: decision.hostname }
                        : {}),
                    ...(decision.platform
                        ? { platform: decision.platform }
                        : {}),
                    ...(decision.cliVersion
                        ? { cliVersion: decision.cliVersion }
                        : {}),
                    ...originDetails(origin),
                },
            }),
        );
    }

    /** The sign-in events of a user's own account in the last 30 days, newest first. */
    async listOwn(userUuid: string, take: number): Promise<SignInEventDto[]> {
        const events = await this.repository.find({
            where: {
                userUuid,
                createdAt: MoreThan(
                    new Date(Date.now() - OWN_EVENTS_WINDOW_MS),
                ),
            },
            order: { createdAt: 'DESC' },
            take,
        });
        return events.map((event) => {
            const details = event.details as Record<string, unknown>;
            const text = (key: string): string | undefined =>
                typeof details[key] === 'string' ? details[key] : undefined;
            const byOtherUser = event.actorUuid !== userUuid;
            // The address of another user, such as an admin who signed the
            // account out, is that user's personal data. Without an actor,
            // the caller acted on this account (a refused sign-in, a reused
            // refresh token), and its address is what the user needs to see.
            const showsAddress = event.actorUuid === null || !byOtherUser;
            return {
                uuid: event.uuid,
                type: event.type,
                createdAt: event.createdAt,
                method: text('method'),
                device: text('device') ?? text('hostname'),
                ip: showsAddress ? text('ip') : undefined,
                // revocations store `user`, `admin` or `reuse` under the same key
                reason:
                    event.type === AuthEventType.SIGN_IN_FAILED
                        ? (text('reason') as SignInFailureReason | undefined)
                        : undefined,
                newDevice: details.newDevice === true,
                byOtherUser,
            };
        });
    }

    /** Whether the user signed in before, but never from this device. */
    private async isNewDevice(
        userUuid: string,
        device: string,
    ): Promise<boolean> {
        const since = new Date(Date.now() - KNOWN_DEVICE_WINDOW_MS);
        // an aggregate without GROUP BY always returns one row
        const [row]: { known: boolean | null; any: boolean }[] =
            await this.repository.query(
                `SELECT bool_or(details->>'device' = $3) AS known, count(*) > 0 AS any
                 FROM auth_event
                 WHERE "userUuid" = $1 AND "createdAt" > $2 AND type = 'SIGN_IN_SUCCEEDED'`,
                [userUuid, since, device],
            );
        return row.any && row.known !== true;
    }

    private async save(
        event: Pick<AuthEventEntity, 'type' | 'details'> &
            Partial<
                Pick<AuthEventEntity, 'actorUuid' | 'userUuid' | 'identity'>
            >,
    ): Promise<void> {
        await this.repository.insert(event);
    }

    private async write(record: () => Promise<void>): Promise<void> {
        try {
            await record();
        } catch (error) {
            logger.error(`Could not write an auth event: ${String(error)}`);
        }
    }
}

const originDetails = (origin: RequestOrigin): Record<string, string> => ({
    ...(origin.ip === null ? {} : { ip: origin.ip }),
    ...(origin.userAgent === undefined ? {} : { userAgent: origin.userAgent }),
});
