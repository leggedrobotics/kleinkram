import { appVersion } from '@/app-version';
import { AuthAuditService } from '@/services/auth-audit.service';
import { SessionService } from '@/services/session.service';
import { signingKey } from '@/services/signing-keys';
import type {
    DeviceAuthorizationDto,
    DownloadLinkDto,
} from '@kleinkram/api-dto';
import {
    AccessGroupEntity,
    AffiliationGroupService,
    FileEntity,
    GroupMembershipEntity,
    loadAccessConfig,
    UserEntity,
} from '@kleinkram/backend-common';
import { redis } from '@kleinkram/backend-common/consts';
import { AuthEventEntity } from '@kleinkram/backend-common/entities/auth/auth-event.entity';
import { SessionEntity } from '@kleinkram/backend-common/entities/auth/session.entity';
import {
    buildFile,
    insertFile,
} from '@kleinkram/backend-common/entities/file/file-version.helpers';

import {
    AccessGroupRights,
    FileState,
    FileType,
    SessionKind,
    TriggerType,
    USER_DISABLED_ERROR_CODE,
    UserRole,
} from '@kleinkram/shared';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Redis } from 'ioredis';
import { randomUUID } from 'node:crypto';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../auth/utilities';
import {
    createActionUsingPost,
    createMissionUsingPost,
    createProjectUsingPost,
    getAuthHeaders,
} from '../utils/api-calls';
import {
    database,
    DEV_ACCESS_CONFIG_PATH,
    getUserFromDatabase,
    mockDatabaseUser,
} from '../utils/database-utilities';
import { createActionApiKey, setupDatabaseHooks } from '../utils/test-helpers';

/** fake-oauth hands out `fake-auth-code-<user id>`; user 2 is internal-user@leggedrobotics.com */
const CODE = 'fake-auth-code-2';
const EMAIL = 'internal-user@leggedrobotics.com';

// eslint-disable-next-line @typescript-eslint/naming-convention
const JSON_HEADERS = { 'Content-Type': 'application/json' };

const cookiePairs = (response: Response): string[] =>
    response.headers
        .getSetCookie()
        .map((cookie) => cookie.split(';')[0] ?? '')
        .filter((pair) => !pair.endsWith('='));

/** Runs the fake-oauth round trip like a browser; returns the callback. */
const oauthCallback = async (): Promise<Response> => {
    const start = await fetch(`${DEFAULT_URL}/auth/fake-oauth`, {
        redirect: 'manual',
    });
    const state =
        new URL(start.headers.get('location') ?? '').searchParams.get(
            'state',
        ) ?? '';
    return fetch(
        `${DEFAULT_URL}/auth/fake-oauth/callback?${new URLSearchParams({ code: CODE, state }).toString()}`,
        {
            redirect: 'manual',
            headers: { cookie: cookiePairs(start).join('; ') },
        },
    );
};

/**
 * Forgets the requests the rate limits counted, so a run does not start
 * blocked by the suites before it.
 */
const resetRateLimits = async (): Promise<void> => {
    const client = new Redis(redis);
    try {
        const keys = await client.keys('{*:default}:*');
        if (keys.length > 0) await client.del(...keys);
    } finally {
        client.disconnect();
    }
};

const userByEmail = async (email: string): Promise<UserEntity> =>
    database.getRepository(UserEntity).findOneOrFail({
        where: { email },
    });

describe('User offboarding credentials', () => {
    setupDatabaseHooks();
    beforeAll(resetRateLimits);
    afterAll(resetRateLimits);

    let admin: UserEntity;

    beforeEach(async () => {
        const affiliationGroupService = new AffiliationGroupService(
            database.getRepository(AccessGroupEntity),
            database.getRepository(GroupMembershipEntity),
        );
        await affiliationGroupService.upsertAccessGroups(
            loadAccessConfig(DEV_ACCESS_CONFIG_PATH),
        );
        await affiliationGroupService.createPublicAccessGroup();
        // external, so the internal address stays free for fake-oauth
        ({ user: admin } = await generateAndFetchDatabaseUser(
            'external',
            'admin',
        ));
    }, 60_000);

    const disable = async (user: UserEntity): Promise<Response> => {
        const { email } = await database
            .getRepository(UserEntity)
            .findOneOrFail({
                where: { uuid: user.uuid },
                select: { uuid: true, email: true },
            });
        return fetch(`${DEFAULT_URL}/users/${user.uuid}/disable`, {
            method: 'POST',
            headers: { ...getAuthHeaders(admin), ...JSON_HEADERS },
            body: JSON.stringify({ email }),
        });
    };

    /** Marks a user disabled without the revocations the endpoint does. */
    const markDisabled = (user: UserEntity) =>
        database
            .getRepository(UserEntity)
            .update({ uuid: user.uuid }, { disabledAt: new Date() });

    test('if a disabled user signs in with OAuth, should send them to the login page with user_disabled', async () => {
        const first = await oauthCallback();
        expect(first.headers.get('location') ?? '').toContain('/landing');
        expect(await disable(await userByEmail(EMAIL))).toHaveProperty(
            'status',
            200,
        );

        const again = await oauthCallback();

        const location = new URL(again.headers.get('location') ?? '');
        expect(location.pathname).toContain('/login');
        expect(location.searchParams.get('error_state')).toBe(
            USER_DISABLED_ERROR_CODE,
        );
        expect(cookiePairs(again).join(';')).not.toContain('authtoken=');
    });

    test('if a disabled user refreshes their session, should answer 401 with user_disabled', async () => {
        const callback = await oauthCallback();
        const refreshCookie =
            cookiePairs(callback).find((pair) =>
                pair.startsWith('refreshtoken='),
            ) ?? '';
        expect(refreshCookie).not.toBe('');
        await markDisabled(await userByEmail(EMAIL));

        const response = await fetch(`${DEFAULT_URL}/auth/refresh-token`, {
            method: 'POST',
            headers: {
                // eslint-disable-next-line @typescript-eslint/naming-convention
                'kleinkram-client-version': appVersion,
                cookie: refreshCookie,
            },
        });

        expect(response.status).toBe(401);
        expect(((await response.json()) as { code?: string }).code).toBe(
            USER_DISABLED_ERROR_CODE,
        );
    });

    test('if the user is disabled after approving a CLI login, should deny the login', async () => {
        const user = await getUserFromDatabase(
            await mockDatabaseUser(
                'offboarding-device@leggedrobotics.com',
                'Offboarding Device User',
                UserRole.USER,
            ),
        );
        const started = await fetch(`${DEFAULT_URL}/cli/device`, {
            method: 'POST',
            headers: { ...getAuthHeaders(), ...JSON_HEADERS },
            body: JSON.stringify({
                hostname: 'anymal-d-042',
                platform: 'Linux x86_64',
                cliVersion: '0.67.0',
            }),
        });
        const authorization = (await started.json()) as DeviceAuthorizationDto;
        const approve = await fetch(
            `${DEFAULT_URL}/cli/device/${authorization.userCode}/approve`,
            { method: 'POST', headers: getAuthHeaders(user) },
        );
        expect(approve.status).toBe(200);
        await markDisabled(user);

        const poll = await fetch(`${DEFAULT_URL}/cli/device/token`, {
            method: 'POST',
            headers: { ...getAuthHeaders(), ...JSON_HEADERS },
            body: JSON.stringify({ deviceCode: authorization.deviceCode }),
        });

        expect(poll.status).toBe(200);
        expect(((await poll.json()) as { status: string }).status).toBe(
            'denied',
        );
    });

    test('if the user is disabled while a sign-in completes, should end the new session', async () => {
        const { user } = await generateAndFetchDatabaseUser('internal', 'user');
        const sessionService = new SessionService(
            database.getRepository(SessionEntity),
            new JwtService({ secret: signingKey('access-token') }),
            new ConfigService(),
            new AuthAuditService(database.getRepository(AuthEventEntity)),
        );
        const { session } = await sessionService.create(user, {
            kind: SessionKind.WEB,
            name: 'sign-in in progress',
        });
        const { email } = await database
            .getRepository(UserEntity)
            .findOneOrFail({
                where: { uuid: user.uuid },
                select: { uuid: true, email: true },
            });
        await markDisabled(user);

        const refusal = await sessionService.confirmLogin(
            session,
            email ?? undefined,
        );

        expect(refusal).toBe('disabled');
        const stored = await database
            .getRepository(SessionEntity)
            .findOneOrFail({ where: { uuid: session.uuid } });
        expect(stored.revokedAt).not.toBeNull();
    });

    describe('with a mission of the user', () => {
        let user: UserEntity;
        let missionUuid: string;

        beforeEach(async () => {
            ({ user } = await generateAndFetchDatabaseUser('internal', 'user'));
            const projectUuid = await createProjectUsingPost(
                {
                    name: `offboarding_${randomUUID().slice(0, 8)}`,
                    description: 'Offboarding credentials project',
                    requiredMetadataTypes: [],
                    accessGroups: [],
                },
                user,
            );
            missionUuid = await createMissionUsingPost(
                {
                    name: `mission_${randomUUID().slice(0, 8)}`,
                    projectUUID: projectUuid,
                    metadata: {},
                    ignoreMissingMetadata: true,
                },
                user,
            );
        });

        const addFile = (): Promise<FileEntity> =>
            insertFile(
                database.manager,
                buildFile({
                    filename: `run_${randomUUID().slice(0, 8)}.mcap`,
                    mission: { uuid: missionUuid },
                    creator: { uuid: user.uuid },
                    date: new Date(),
                    type: FileType.MCAP,
                    size: 1,
                    state: FileState.OK,
                }),
            );

        test('if the creator of an action is disabled, should reject its action key with user_disabled', async () => {
            const { apikey } = await createActionApiKey({
                missionUuid,
                userUuid: user.uuid,
                rights: AccessGroupRights.WRITE,
            });
            await markDisabled(user);

            const response = await fetch(`${DEFAULT_URL}/users/me`, {
                headers: {
                    // eslint-disable-next-line @typescript-eslint/naming-convention
                    'kleinkram-client-version': appVersion,
                    // eslint-disable-next-line @typescript-eslint/naming-convention
                    'x-api-key': apikey,
                },
            });

            expect(response.status).toBe(401);
            expect(((await response.json()) as { code?: string }).code).toBe(
                USER_DISABLED_ERROR_CODE,
            );
        });

        test('if a trigger stays with a disabled user, should answer its webhook with 404', async () => {
            const templateUuid = await createActionUsingPost(
                {
                    name: `offboarding-${randomUUID().slice(0, 8)}`,
                    description: 'desc',
                    accessRights: AccessGroupRights.READ,
                    dockerImage: 'hello-world',
                    maxRuntime: 10,
                    cpuCores: 1,
                    cpuMemory: 2,
                    gpuMemory: 0,
                },
                user,
            );
            const created = await fetch(`${DEFAULT_URL}/triggers`, {
                method: 'POST',
                headers: { ...getAuthHeaders(user), ...JSON_HEADERS },
                body: JSON.stringify({
                    name: `trigger-${randomUUID().slice(0, 8)}`,
                    description: 'desc',
                    type: TriggerType.WEBHOOK,
                    missionUuid,
                    templateUuid,
                    config: {},
                }),
            });
            expect(created.status).toBe(201);
            const { uuid } = (await created.json()) as { uuid: string };
            expect(await disable(user)).toHaveProperty('status', 200);

            const hook = await fetch(`${DEFAULT_URL}/hooks/actions/${uuid}`, {
                method: 'POST',
                headers: {
                    // eslint-disable-next-line @typescript-eslint/naming-convention
                    'kleinkram-client-version': appVersion,
                    ...JSON_HEADERS,
                },
                body: '{}',
            });

            expect(hook.status).toBe(404);
        });

        test('if a download link outlives the revocation of its disabled creator, should answer 410', async () => {
            const file = await addFile();
            const created = await fetch(
                `${DEFAULT_URL}/files/${file.uuid}/download-links`,
                {
                    method: 'POST',
                    headers: { ...getAuthHeaders(user), ...JSON_HEADERS },
                    body: '{}',
                },
            );
            expect(created.status).toBe(201);
            const link = (await created.json()) as DownloadLinkDto;
            await markDisabled(user);

            const response = await fetch(link.url, { redirect: 'manual' });

            expect(response.status).toBe(410);
        });

        test('if the creator of a Foxglove link is disabled, should answer 410', async () => {
            const file = await addFile();
            const created = await fetch(`${DEFAULT_URL}/files/foxglove-links`, {
                method: 'POST',
                headers: { ...getAuthHeaders(user), ...JSON_HEADERS },
                body: JSON.stringify({ fileUuids: [file.uuid] }),
            });
            const { links } = (await created.json()) as {
                links: { url: string }[];
            };
            const given = new URL(links[0]?.url ?? '');
            await markDisabled(user);

            const response = await fetch(
                new URL(`${given.pathname}${given.search}`, DEFAULT_URL),
                { headers: getAuthHeaders(), redirect: 'manual' },
            );

            expect(response.status).toBe(410);
        });

        test('if a user is disabled, should report the revoked download links in the response', async () => {
            const file = await addFile();
            const created = await fetch(
                `${DEFAULT_URL}/files/${file.uuid}/download-links`,
                {
                    method: 'POST',
                    headers: { ...getAuthHeaders(user), ...JSON_HEADERS },
                    body: '{}',
                },
            );
            expect(created.status).toBe(201);

            const response = await disable(user);

            expect(response.status).toBe(200);
            expect(await response.json()).toMatchObject({
                downloadLinkCount: 1,
                canceledActionCount: 0,
            });
        });
    });
});
