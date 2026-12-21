import type { SignInEventsDto } from '@kleinkram/api-dto/types/user/sign-in-event.dto';
import { AuthEventEntity, UserEntity } from '@kleinkram/backend-common';
import { SessionEntity } from '@kleinkram/backend-common/entities/auth/session.entity';
import { AuthEventType } from '@kleinkram/shared';
import { getAuthHeaders } from '../utils/api-calls';
import { database } from '../utils/database-utilities';
import { setupDatabaseHooks } from '../utils/test-helpers';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from './utilities';

const OWN_ADDRESS = '203.0.113.7';

const ownSignIns = async (user: UserEntity): Promise<SignInEventsDto> => {
    const response = await fetch(`${DEFAULT_URL}/users/me/sign-ins`, {
        headers: getAuthHeaders(user),
    });
    expect(response.status).toBe(200);
    return (await response.json()) as SignInEventsDto;
};

describe('Own sign-in history', () => {
    setupDatabaseHooks();

    let admin: UserEntity;
    let user: UserEntity;

    beforeEach(async () => {
        ({ user: admin } = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        ));
        ({ user } = await generateAndFetchDatabaseUser('internal', 'user'));
        await database.getRepository(AuthEventEntity).save({
            type: AuthEventType.SIGN_IN_SUCCEEDED,
            actorUuid: user.uuid,
            userUuid: user.uuid,
            details: {
                method: 'fake-oauth',
                device: 'Firefox on Linux',
                ip: OWN_ADDRESS,
            },
        });

        const response = await fetch(
            `${DEFAULT_URL}/users/${user.uuid}/sessions/revoke`,
            { method: 'POST', headers: getAuthHeaders(admin) },
        );
        expect(response.status).toBe(200);
        // stands in for the user signing in again: the test session is the
        // only one `getAuthHeaders` signs tokens for
        await database
            .getRepository(SessionEntity)
            .update(
                { userUuid: user.uuid },
                { revokedAt: null, revokedReason: null },
            );
    });

    test('if an admin signed the user out, should leave out the address of the admin', async () => {
        // the admin's address is recorded, so its absence below is the redaction
        const stored = await database
            .getRepository(AuthEventEntity)
            .findOneOrFail({
                where: {
                    type: AuthEventType.SESSIONS_REVOKED,
                    userUuid: user.uuid,
                },
            });
        expect(stored.details).toHaveProperty('ip');

        const { events } = await ownSignIns(user);
        const signOut = events.find(
            (event) => event.type === AuthEventType.SESSIONS_REVOKED,
        );
        expect(signOut?.byOtherUser).toBe(true);
        expect(signOut?.ip).toBeUndefined();
    });

    test('if an admin signed the user out, should still show the address of the user’s own sign-in', async () => {
        const { events } = await ownSignIns(user);
        const signIn = events.find(
            (event) => event.type === AuthEventType.SIGN_IN_SUCCEEDED,
        );
        expect(signIn?.byOtherUser).toBe(false);
        expect(signIn?.ip).toBe(OWN_ADDRESS);
    });
});
