import type {
    CliConfigDto,
    DeviceAuthorizationDto,
    DeviceAuthorizationInfoDto,
    DeviceTokenDto,
} from '@kleinkram/api-dto';
import { SessionEntity } from '@kleinkram/backend-common/entities/auth/session.entity';
import { UserEntity } from '@kleinkram/backend-common/entities/user/user.entity';
import { UserRole } from '@kleinkram/shared';
import jwt from 'jsonwebtoken';
import { IsNull } from 'typeorm';
import { getAuthHeaders } from '../../utils/api-calls';
import {
    database,
    getUserFromDatabase,
    mockDatabaseUser,
} from '../../utils/database-utilities';
import { setupDatabaseHooks } from '../../utils/test-helpers';
import { DEFAULT_URL } from '../utilities';

// eslint-disable-next-line @typescript-eslint/naming-convention
const JSON_HEADERS = { 'Content-Type': 'application/json' };

const startLogin = async (): Promise<DeviceAuthorizationDto> => {
    const response = await fetch(`${DEFAULT_URL}/cli/device`, {
        method: 'POST',
        headers: { ...getAuthHeaders(), ...JSON_HEADERS },
        body: JSON.stringify({
            hostname: 'anymal-d-042',
            platform: 'Linux x86_64',
            cliVersion: '0.67.0',
        }),
    });
    expect(response.status).toBe(200);
    return (await response.json()) as DeviceAuthorizationDto;
};

const poll = async (deviceCode: string): Promise<DeviceTokenDto> => {
    const response = await fetch(`${DEFAULT_URL}/cli/device/token`, {
        method: 'POST',
        headers: { ...getAuthHeaders(), ...JSON_HEADERS },
        body: JSON.stringify({ deviceCode }),
    });
    expect(response.status).toBe(200);
    return (await response.json()) as DeviceTokenDto;
};

/**
 * A user who approved a login, then signed out of the browser: no session
 * is left for an admin sign-out to end.
 */
const approveThenSignOut = async (
    email: string,
): Promise<{ userUuid: string; deviceCode: string }> => {
    const user = await getUserFromDatabase(
        await mockDatabaseUser(email, 'Device Signed Out User', UserRole.USER),
    );
    const authorization = await startLogin();
    const approve = await fetch(
        `${DEFAULT_URL}/cli/device/${authorization.userCode}/approve`,
        { method: 'POST', headers: getAuthHeaders(user) },
    );
    expect(approve.status).toBe(200);
    await database
        .getRepository(SessionEntity)
        .update(
            { userUuid: user.uuid, revokedAt: IsNull() },
            { revokedAt: new Date(), revokedReason: 'logout' },
        );
    return { userUuid: user.uuid, deviceCode: authorization.deviceCode };
};

const pollStatus = async (deviceCode: string): Promise<string> => {
    const result = await poll(deviceCode);
    return result.status;
};

describe('CLI Device Login', () => {
    setupDatabaseHooks();

    test('should describe the instance without login or client version', async () => {
        const response = await fetch(`${DEFAULT_URL}/cli/config`);
        expect(response.status).toBe(200);

        const config = (await response.json()) as CliConfigDto;
        expect(config.apiUrl).toBeTruthy();
        expect(config.frontendUrl).toBeTruthy();
        expect(config.s3Url).toMatch(/^https?:\/\//);
        expect(config.minCliVersion).toMatch(/^\d+\.\d+\.\d+$/);
        expect(config.deviceFlow).toBe(true);
        expect(config.callbackNonce).toBe(true);
    });

    test('should hand out tokens once after the user approves the code', async () => {
        const userId = await mockDatabaseUser(
            'device-login@leggedrobotics.com',
            'Device Login User',
            UserRole.USER,
        );
        const user = await getUserFromDatabase(userId);

        const authorization = await startLogin();
        expect(authorization.userCode).toMatch(/^[A-Z]{4}-[A-Z]{4}$/);
        expect(authorization.verificationUriComplete).toContain(
            `/cli/activate?code=${authorization.userCode}`,
        );

        expect(await pollStatus(authorization.deviceCode)).toBe('pending');

        // the approval page shows the machine
        const info = await fetch(
            `${DEFAULT_URL}/cli/device/${authorization.userCode.toLowerCase()}`,
            { headers: getAuthHeaders(user) },
        );
        expect(info.status).toBe(200);
        const infoBody = (await info.json()) as DeviceAuthorizationInfoDto;
        expect(infoBody.status).toBe('pending');
        expect(infoBody.hostname).toBe('anymal-d-042');

        const approve = await fetch(
            `${DEFAULT_URL}/cli/device/${authorization.userCode}/approve`,
            { method: 'POST', headers: getAuthHeaders(user) },
        );
        expect(approve.status).toBe(200);
        const approved = (await approve.json()) as DeviceAuthorizationInfoDto;
        expect(approved.status).toBe('approved');
        expect(approved).not.toHaveProperty('ipAddress');

        const tokens = await poll(authorization.deviceCode);
        expect(tokens.status).toBe('approved');
        const payload = jwt.decode(tokens.authToken ?? '') as {
            uuid: string;
        };
        expect(payload.uuid).toBe(user.uuid);

        // the tokens work
        const me = await fetch(`${DEFAULT_URL}/users/me`, {
            headers: {
                ...getAuthHeaders(),
                cookie: `authtoken=${tokens.authToken ?? ''}`,
            },
        });
        expect(me.status).toBe(200);

        // and are handed out only once
        expect(await pollStatus(authorization.deviceCode)).toBe('expired');

        // a late decision does not bring the collected login back
        const lateApprove = await fetch(
            `${DEFAULT_URL}/cli/device/${authorization.userCode}/approve`,
            { method: 'POST', headers: getAuthHeaders(user) },
        );
        expect(lateApprove.status).toBe(404);
        expect(await pollStatus(authorization.deviceCode)).toBe('expired');
    });

    test('should report a denied login to the CLI', async () => {
        const userId = await mockDatabaseUser(
            'device-deny@leggedrobotics.com',
            'Device Deny User',
            UserRole.USER,
        );
        const user = await getUserFromDatabase(userId);

        const authorization = await startLogin();
        const deny = await fetch(
            `${DEFAULT_URL}/cli/device/${authorization.userCode}/deny`,
            { method: 'POST', headers: getAuthHeaders(user) },
        );
        expect(deny.status).toBe(200);

        // a decided login cannot be approved afterwards
        const approve = await fetch(
            `${DEFAULT_URL}/cli/device/${authorization.userCode}/approve`,
            { method: 'POST', headers: getAuthHeaders(user) },
        );
        expect(approve.status).toBe(400);

        expect(await pollStatus(authorization.deviceCode)).toBe('denied');
    });

    test('should require a signed in user to approve a code', async () => {
        const authorization = await startLogin();
        const approve = await fetch(
            `${DEFAULT_URL}/cli/device/${authorization.userCode}/approve`,
            { method: 'POST', headers: getAuthHeaders() },
        );
        expect(approve.status).toBe(401);
        expect(await pollStatus(authorization.deviceCode)).toBe('pending');
    });

    test('if an admin signs the user out after the approval, should deny the login', async () => {
        const user = await getUserFromDatabase(
            await mockDatabaseUser(
                'device-revoked@leggedrobotics.com',
                'Device Revoked User',
                UserRole.USER,
            ),
        );
        const admin = await getUserFromDatabase(
            await mockDatabaseUser(
                'device-admin@leggedrobotics.com',
                'Device Admin',
                UserRole.ADMIN,
            ),
        );

        const authorization = await startLogin();
        const approve = await fetch(
            `${DEFAULT_URL}/cli/device/${authorization.userCode}/approve`,
            { method: 'POST', headers: getAuthHeaders(user) },
        );
        expect(approve.status).toBe(200);

        const revoke = await fetch(
            `${DEFAULT_URL}/users/${user.uuid}/sessions/revoke`,
            { method: 'POST', headers: getAuthHeaders(admin) },
        );
        expect(revoke.status).toBe(200);

        expect(await pollStatus(authorization.deviceCode)).toBe('denied');
    });
    test('if an admin signs out a user without sessions after the approval, should deny the login', async () => {
        const { userUuid, deviceCode } = await approveThenSignOut(
            'device-no-session@leggedrobotics.com',
        );
        const admin = await getUserFromDatabase(
            await mockDatabaseUser(
                'device-admin-2@leggedrobotics.com',
                'Device Admin',
                UserRole.ADMIN,
            ),
        );

        const revoke = await fetch(
            `${DEFAULT_URL}/users/${userUuid}/sessions/revoke`,
            { method: 'POST', headers: getAuthHeaders(admin) },
        );
        expect(revoke.status).toBe(200);

        expect(await pollStatus(deviceCode)).toBe('denied');
    });

    test('if an admin changes the email of a user without sessions after the approval, should deny the login', async () => {
        const { userUuid, deviceCode } = await approveThenSignOut(
            'device-email-change@leggedrobotics.com',
        );
        const admin = await getUserFromDatabase(
            await mockDatabaseUser(
                'device-admin-3@leggedrobotics.com',
                'Device Admin',
                UserRole.ADMIN,
            ),
        );

        const change = await fetch(`${DEFAULT_URL}/users/${userUuid}/email`, {
            method: 'PUT',
            headers: { ...getAuthHeaders(admin), ...JSON_HEADERS },
            body: JSON.stringify({
                email: 'device-email-changed@leggedrobotics.com',
            }),
        });
        expect(change.status).toBe(200);

        expect(await pollStatus(deviceCode)).toBe('denied');
    });

    test('if an admin sign-out runs after a later one was stored, should keep the later cutoff', async () => {
        const user = await getUserFromDatabase(
            await mockDatabaseUser(
                'device-cutoff@leggedrobotics.com',
                'Device Cutoff User',
                UserRole.USER,
            ),
        );
        const admin = await getUserFromDatabase(
            await mockDatabaseUser(
                'device-admin-4@leggedrobotics.com',
                'Device Admin',
                UserRole.ADMIN,
            ),
        );
        const later = new Date(Date.now() + 60 * 60 * 1000);
        await database
            .getRepository(UserEntity)
            .update({ uuid: user.uuid }, { sessionsRevokedAt: later });

        const revoke = await fetch(
            `${DEFAULT_URL}/users/${user.uuid}/sessions/revoke`,
            { method: 'POST', headers: getAuthHeaders(admin) },
        );
        expect(revoke.status).toBe(200);

        const stored = await database.getRepository(UserEntity).findOne({
            where: { uuid: user.uuid },
            select: { uuid: true, sessionsRevokedAt: true },
        });
        expect(stored?.sessionsRevokedAt?.getTime()).toBe(later.getTime());
    });

    test('if the user signs out before polling, should still hand out the approved login', async () => {
        const { deviceCode } = await approveThenSignOut(
            'device-own-sign-out@leggedrobotics.com',
        );

        expect(await pollStatus(deviceCode)).toBe('approved');
    });

    test('should return 404 for an unknown code', async () => {
        const userId = await mockDatabaseUser(
            'device-unknown@leggedrobotics.com',
            'Device Unknown User',
            UserRole.USER,
        );
        const user = await getUserFromDatabase(userId);
        const response = await fetch(`${DEFAULT_URL}/cli/device/BBBB-CCCC`, {
            headers: getAuthHeaders(user),
        });
        expect(response.status).toBe(404);
    });

    test('should report an unknown device code as expired', async () => {
        expect(await pollStatus('not-a-real-device-code')).toBe('expired');
    });
});
