import {
    API_KEY_REGEX_SOURCE,
    ApiKeyPrefix,
    apiKeyDigest,
    apiKeyDisplayHint,
    isWellFormedApiKey,
    issueApiKey,
    maskApiKeys,
} from '@kleinkram/backend-common';
import { createHash } from 'node:crypto';

describe('API key format', () => {
    test('should issue keys of prefix, 30 random and 6 checksum characters', () => {
        const action = issueApiKey(ApiKeyPrefix.ACTION).plaintext;
        const personal = issueApiKey(ApiKeyPrefix.PERSONAL).plaintext;

        expect(action).toMatch(/^kka_[0-9A-Za-z]{36}$/);
        expect(personal).toMatch(/^kkp_[0-9A-Za-z]{36}$/);
        expect(new RegExp(API_KEY_REGEX_SOURCE).test(action)).toBe(true);
    });

    test('should issue a different key every time', () => {
        const keys = new Set(
            Array.from(
                { length: 1000 },
                () => issueApiKey(ApiKeyPrefix.ACTION).plaintext,
            ),
        );
        expect(keys.size).toBe(1000);
    });

    test('should accept issued keys and reject a changed character', () => {
        for (let index = 0; index < 200; index++) {
            const key = issueApiKey(ApiKeyPrefix.ACTION).plaintext;
            expect(isWellFormedApiKey(key)).toBe(true);

            const position = 4 + (index % 36);
            const replacement = key[position] === 'x' ? 'y' : 'x';
            const typo =
                key.slice(0, position) + replacement + key.slice(position + 1);
            expect(isWellFormedApiKey(typo)).toBe(false);
        }
    });

    test('if the prefix is unknown, should reject the key', () => {
        const key = issueApiKey(ApiKeyPrefix.ACTION).plaintext;
        expect(isWellFormedApiKey(`kkz${key.slice(3)}`)).toBe(false);
    });

    test('should accept legacy UUID keys and reject other strings', () => {
        expect(isWellFormedApiKey('3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e')).toBe(
            true,
        );
        expect(isWellFormedApiKey('')).toBe(false);
        expect(isWellFormedApiKey('kka_short')).toBe(false);
        expect(isWellFormedApiKey(` kka_${'a'.repeat(36)}`)).toBe(false);
        expect(
            isWellFormedApiKey(
                `${issueApiKey(ApiKeyPrefix.ACTION).plaintext}\n`,
            ),
        ).toBe(false);
        expect(isWellFormedApiKey('a'.repeat(100_000))).toBe(false);
    });

    test('if the value is not a string, should reject it', () => {
        // what cookie-parser makes of `clikey=j:["<uuid>"]`
        expect(
            isWellFormedApiKey(['3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e']),
        ).toBe(false);
        expect(isWellFormedApiKey({ key: 'value' })).toBe(false);
        expect(isWellFormedApiKey(undefined)).toBe(false);
    });

    test('should digest a key with SHA-256 and a legacy key in lowercase', () => {
        const key = issueApiKey(ApiKeyPrefix.ACTION).plaintext;
        expect(apiKeyDigest(key)).toEqual(
            createHash('sha256').update(key).digest(),
        );

        const legacy = '3F2B8C1E-4D5A-4B6C-8D7E-9F0A1B2C3D4E';
        expect(apiKeyDigest(legacy)).toEqual(
            createHash('sha256').update(legacy.toLowerCase()).digest(),
        );
    });

    test('should show the prefix and the last four characters', () => {
        const issued = issueApiKey(ApiKeyPrefix.ACTION);
        expect(issued.displayHint).toBe(`kka_…${issued.plaintext.slice(-4)}`);
        expect(apiKeyDisplayHint('3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e')).toBe(
            '…3d4e',
        );
    });

    test('should mask every prefixed key in a text', () => {
        const first = issueApiKey(ApiKeyPrefix.ACTION).plaintext;
        const second = issueApiKey(ApiKeyPrefix.PERSONAL).plaintext;

        expect(maskApiKeys(`a=${first} b=${second} c=${first}`)).toBe(
            'a=kka_*** b=kkp_*** c=kka_***',
        );
        expect(maskApiKeys('nothing to hide')).toBe('nothing to hide');
    });

    test('should mask a key that is glued to a name or another word', () => {
        const key = issueApiKey(ApiKeyPrefix.ACTION).plaintext;
        expect(maskApiKeys(`token_${key}_end`)).toBe('token_kka_***_end');
    });
});
