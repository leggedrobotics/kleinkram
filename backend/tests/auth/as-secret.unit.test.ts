import env, { asSecret } from '@kleinkram/backend-common/environment';
import { randomBytes } from 'node:crypto';

const KEY = 'KLEINKRAM_TEST_SECRET';

describe('Secrets from the environment', () => {
    afterEach(() => {
        // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
        delete process.env[KEY];
    });

    test('if a secret is a placeholder, should refuse it and name the variable', () => {
        process.env[KEY] = '  Change-Me ';
        expect(() => asSecret(KEY)).toThrow(KEY);
    });

    test('if a secret is a placeholder, should refuse it also without a minimal length', () => {
        process.env[KEY] = 'password';
        expect(() => asSecret(KEY, 0)).toThrow('placeholder');
    });

    test('if a secret is shorter than 32 characters, should refuse it and explain how to generate one', () => {
        process.env[KEY] = 'a'.repeat(31);
        expect(() => asSecret(KEY)).toThrow('openssl rand -hex 32');
    });

    test('should accept the output of openssl rand -hex 32', () => {
        const secret = randomBytes(32).toString('hex');
        process.env[KEY] = secret;
        expect(asSecret(KEY)).toBe(secret);
    });
});

describe('JWT secret', () => {
    const saved = { DEV: process.env.DEV, JWT_SECRET: process.env.JWT_SECRET };
    const DEV_SECRET = 'dev-only-jwt-secret-do-not-use-in-deployments';

    afterEach(() => {
        for (const [key, value] of Object.entries(saved)) {
            if (value === undefined) {
                // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
                delete process.env[key];
            } else {
                process.env[key] = value;
            }
        }
    });

    test('if DEV is not true, should refuse the development secret of the repository', () => {
        process.env.JWT_SECRET = DEV_SECRET;
        for (const dev of ['false', undefined]) {
            if (dev === undefined) delete process.env.DEV;
            else process.env.DEV = dev;
            expect(() => env.JWT_SECRET).toThrow('DEV=true');
        }
    });

    test('if DEV is true, should accept the development secret of the repository', () => {
        process.env.JWT_SECRET = DEV_SECRET;
        process.env.DEV = 'true';
        expect(env.JWT_SECRET).toBe(DEV_SECRET);
    });

    test('if DEV is not true, should accept a generated secret', () => {
        const secret = randomBytes(32).toString('hex');
        process.env.JWT_SECRET = secret;
        process.env.DEV = 'false';
        expect(env.JWT_SECRET).toBe(secret);
    });
});
