import { asSecret } from '@kleinkram/backend-common/environment';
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
