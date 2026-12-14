import { signingKey } from '@/services/signing-keys';
import jwt from 'jsonwebtoken';
import { getAuthHeaders } from '../../utils/api-calls';
import {
    getJwtToken,
    getUserFromDatabase,
    mockDatabaseUser,
} from '../../utils/database-utilities';
import { setupDatabaseHooks } from '../../utils/test-helpers';
import { DEFAULT_URL } from '../utilities';

interface SessionClaims {
    uuid: string;
    sid: string;
}

/** The claims of a valid access token of a new user's session. */
const sessionClaims = async (email: string): Promise<SessionClaims> => {
    const user = await getUserFromDatabase(await mockDatabaseUser(email));
    const { uuid, sid } = jwt.decode(getJwtToken(user)) as SessionClaims;
    return { uuid, sid };
};

const base64url = (value: object): string =>
    Buffer.from(JSON.stringify(value)).toString('base64url');

const meStatus = async (token: string): Promise<number> => {
    const response = await fetch(`${DEFAULT_URL}/users/me`, {
        headers: { ...getAuthHeaders(), cookie: `authtoken=${token}` },
    });
    return response.status;
};

describe('Verify JWT Handling', () => {
    setupDatabaseHooks();

    test('should accept an HS256 token of an active session', async () => {
        const claims = await sessionClaims('jwt-valid@leggedrobotics.com');
        const token = jwt.sign(claims, signingKey('access-token'), {
            algorithm: 'HS256',
        });
        expect(await meStatus(token)).toBe(200);
    });

    test('if a token is signed with another key, it should be rejected', async () => {
        const claims = await sessionClaims('jwt-other-key@leggedrobotics.com');
        const token = jwt.sign(claims, 'this-is-not-the-server-secret');
        expect(await meStatus(token)).toBe(401);
    });

    test('if a token is signed with the raw JWT_SECRET, it should be rejected', async () => {
        const claims = await sessionClaims('jwt-raw-secret@leggedrobotics.com');
        const token = jwt.sign(claims, process.env.JWT_SECRET ?? '');
        expect(await meStatus(token)).toBe(401);
    });

    test('if a token is signed with the Foxglove link key, it should be rejected', async () => {
        const claims = await sessionClaims('jwt-link-key@leggedrobotics.com');
        const token = jwt.sign(claims, signingKey('foxglove-link'));
        expect(await meStatus(token)).toBe(401);
    });

    test('if a token is signed with HS512, it should be rejected', async () => {
        const claims = await sessionClaims('jwt-hs512@leggedrobotics.com');
        const token = jwt.sign(claims, signingKey('access-token'), {
            algorithm: 'HS512',
        });
        expect(await meStatus(token)).toBe(401);
    });

    test('if a token uses the algorithm none, it should be rejected', async () => {
        const claims = await sessionClaims('jwt-none@leggedrobotics.com');
        const token = `${base64url({ alg: 'none', typ: 'JWT' })}.${base64url(claims)}.`;
        expect(await meStatus(token)).toBe(401);
    });

    test('if a token has no session id, it should be rejected', async () => {
        const { uuid } = await sessionClaims('jwt-no-sid@leggedrobotics.com');
        const token = jwt.sign({ uuid }, signingKey('access-token'), {
            algorithm: 'HS256',
        });
        expect(await meStatus(token)).toBe(401);
    });

    test('if a token has no user, it should be rejected', async () => {
        const token = jwt.sign(
            { user: { uuid: '' } },
            signingKey('access-token'),
        );
        expect(await meStatus(token)).toBe(401);
    });
});
