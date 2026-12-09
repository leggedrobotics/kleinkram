import {
    emailMatchesDomain,
    externalUsersAllowed,
    isLoginAllowedToSignIn,
    loadAccessConfig,
    loginMatchesEntry,
} from '@kleinkram/backend-common';
import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import { DEV_ACCESS_CONFIG_PATH } from '../../utils/database-utilities';

describe('Access config loading', () => {
    let directory: string;

    const writeConfig = (content: string): string => {
        const file = path.join(directory, 'access_config.json');
        fs.writeFileSync(file, content);
        return file;
    };

    beforeAll(() => {
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'access-config-'));
    });

    afterAll(() => {
        fs.rmSync(directory, { recursive: true, force: true });
    });

    test('loads the dev config', () => {
        const config = loadAccessConfig(DEV_ACCESS_CONFIG_PATH);
        expect(config.access_groups.length).toBeGreaterThan(0);
    });

    test('fails if ACCESS_CONFIG_PATH is not set', () => {
        const previous = process.env.ACCESS_CONFIG_PATH;
        delete process.env.ACCESS_CONFIG_PATH;
        try {
            expect(() => loadAccessConfig()).toThrow(
                /ACCESS_CONFIG_PATH is not set/,
            );
        } finally {
            if (previous !== undefined) {
                process.env.ACCESS_CONFIG_PATH = previous;
            }
        }
    });

    test('fails if the file does not exist', () => {
        expect(() =>
            loadAccessConfig(path.join(directory, 'missing.json')),
        ).toThrow(/Cannot read access config/);
    });

    test('fails on malformed JSON', () => {
        const file = writeConfig('{ "emails": [], }');
        expect(() => loadAccessConfig(file)).toThrow(
            /Cannot parse access config/,
        );
    });

    test('fails if the arrays are missing', () => {
        const file = writeConfig('{}');
        expect(() => loadAccessConfig(file)).toThrow(/must be arrays/);
    });

    test('fails if an email entry references an undefined group', () => {
        const file = writeConfig(
            JSON.stringify({
                emails: [
                    {
                        email: 'example.com',
                        access_groups: ['11111111-1111-1111-1111-111111111111'],
                    },
                ],
                access_groups: [],
            }),
        );
        expect(() => loadAccessConfig(file)).toThrow(/is not defined/);
    });

    test.each([
        ['missing', undefined],
        ['a string', '"10"'],
        ['not a rights value', '15'],
        ['the internal admin value', '100'],
    ])('fails if the rights of a group are %s', (_, rights) => {
        const group =
            rights === undefined
                ? '{ "name": "Group", "uuid": "11111111-1111-1111-1111-111111111111" }'
                : `{ "name": "Group", "uuid": "11111111-1111-1111-1111-111111111111", "rights": ${rights} }`;
        const file = writeConfig(
            `{ "emails": [], "access_groups": [${group}] }`,
        );
        expect(() => loadAccessConfig(file)).toThrow(
            /"rights" of group "11111111-1111-1111-1111-111111111111" must be one of 0, 10, 20, 30/,
        );
    });

    test.each([0, 10, 20, 30])('accepts %d as rights of a group', (rights) => {
        const file = writeConfig(
            JSON.stringify({
                emails: [],
                access_groups: [
                    {
                        name: 'Group',
                        uuid: '11111111-1111-1111-1111-111111111111',
                        rights,
                    },
                ],
            }),
        );
        expect(loadAccessConfig(file).access_groups[0]?.rights).toBe(rights);
    });

    test('fails if an email entry is not a bare domain', () => {
        const file = writeConfig(
            JSON.stringify({
                emails: [{ email: '@example.com', access_groups: [] }],
                access_groups: [],
            }),
        );
        expect(() => loadAccessConfig(file)).toThrow(/bare mail domain/);
    });

    test.each([
        ['empty', ''],
        ['an address', 'admin@example.com'],
        ['a URL', 'https://example.com'],
        ['padded with spaces', ' example.com '],
        ['a single label', 'localhost'],
        ['a number', 1],
    ])('fails if google_hosted_domain is %s', (_, hostedDomain) => {
        const file = writeConfig(
            JSON.stringify({
                emails: [
                    {
                        email: 'example.com',
                        google_hosted_domain: hostedDomain,
                        access_groups: [],
                    },
                ],
                access_groups: [],
            }),
        );
        expect(() => loadAccessConfig(file)).toThrow(
            /"google_hosted_domain" of "example.com" must be a domain name/,
        );
    });

    test('accepts google_hosted_domain on an email entry', () => {
        const file = writeConfig(
            JSON.stringify({
                emails: [
                    {
                        email: 'example.com',
                        google_hosted_domain: 'example.com',
                        access_groups: [],
                    },
                ],
                access_groups: [],
            }),
        );
        expect(loadAccessConfig(file).emails[0]?.google_hosted_domain).toBe(
            'example.com',
        );
    });
});

describe('Access config allow_external_users', () => {
    let directory: string;

    const load = (config: object) => {
        const file = path.join(directory, 'access_config.json');
        fs.writeFileSync(file, JSON.stringify(config));
        return loadAccessConfig(file);
    };

    const config = {
        emails: [{ email: 'example.com', access_groups: [] }],
        access_groups: [],
    };

    beforeAll(() => {
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'access-config-'));
    });

    afterAll(() => {
        fs.rmSync(directory, { recursive: true, force: true });
    });

    test('should allow external users if the option is absent', () => {
        const loaded = load(config);
        expect(externalUsersAllowed(loaded)).toBe(true);
        expect(isLoginAllowedToSignIn(loaded, { email: 'eve@gmail.com' })).toBe(
            true,
        );
    });

    test('should restrict sign-in to the configured domains if set to false', () => {
        const loaded = load({ ...config, allow_external_users: false });
        expect(externalUsersAllowed(loaded)).toBe(false);
        expect(
            isLoginAllowedToSignIn(loaded, { email: 'alice@example.com' }),
        ).toBe(true);
        expect(
            isLoginAllowedToSignIn(loaded, { email: 'Alice@EXAMPLE.com' }),
        ).toBe(true);
        expect(isLoginAllowedToSignIn(loaded, { email: 'eve@gmail.com' })).toBe(
            false,
        );
        expect(
            isLoginAllowedToSignIn(loaded, { email: 'eve@sub.example.com' }),
        ).toBe(false);
        expect(isLoginAllowedToSignIn(loaded, { email: undefined })).toBe(
            false,
        );
    });

    test.each([['"false"'], [0], [null]])(
        'should fail if the option is %p instead of a boolean',
        (value) => {
            expect(() =>
                load({ ...config, allow_external_users: value }),
            ).toThrow(/"allow_external_users" must be true or false/);
        },
    );

    test('should fail if the option is false and no domain is configured', () => {
        expect(() =>
            load({
                emails: [],
                access_groups: [],
                allow_external_users: false,
            }),
        ).toThrow(/nobody could sign in/);
    });
});

describe('emailMatchesDomain', () => {
    test('matches addresses of the domain', () => {
        expect(emailMatchesDomain('alice@example.com', 'example.com')).toBe(
            true,
        );
        expect(emailMatchesDomain('Alice@Example.COM', 'example.com')).toBe(
            true,
        );
    });

    test('does not match look-alike domains or subdomains', () => {
        expect(emailMatchesDomain('eve@evilexample.com', 'example.com')).toBe(
            false,
        );
        expect(emailMatchesDomain('eve@sub.example.com', 'example.com')).toBe(
            false,
        );
        expect(emailMatchesDomain('eve@example.com.evil', 'example.com')).toBe(
            false,
        );
    });
});

describe('loginMatchesEntry', () => {
    const entry = { email: 'alias.example.com', access_groups: [] };
    const workspaceEntry = { ...entry, google_hosted_domain: 'example.com' };

    test('should match by email domain alone if the entry sets no hosted domain', () => {
        expect(
            loginMatchesEntry(entry, {
                email: 'alice@alias.example.com',
                googleHostedDomain: null,
            }),
        ).toBe(true);
    });

    test('should match if the hosted domain equals the one of the entry, ignoring case', () => {
        expect(
            loginMatchesEntry(workspaceEntry, {
                email: 'alice@alias.example.com',
                googleHostedDomain: 'Example.COM',
            }),
        ).toBe(true);
    });

    test('should not match without a hosted domain if the entry requires one', () => {
        expect(
            loginMatchesEntry(workspaceEntry, {
                email: 'alice@alias.example.com',
            }),
        ).toBe(false);
    });

    test('should not match if the hosted domain differs', () => {
        expect(
            loginMatchesEntry(workspaceEntry, {
                email: 'alice@alias.example.com',
                googleHostedDomain: 'other.com',
            }),
        ).toBe(false);
    });

    test('should not match a matching hosted domain with an email on another domain', () => {
        expect(
            loginMatchesEntry(workspaceEntry, {
                email: 'alice@gmail.com',
                googleHostedDomain: 'example.com',
            }),
        ).toBe(false);
    });
});
