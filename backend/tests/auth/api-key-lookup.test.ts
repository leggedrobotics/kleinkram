import { appVersion } from '@/app-version';
import {
    apiKeyDigest,
    ApiKeyEntity,
    ApiKeyPrefix,
    issueApiKey,
    UserEntity,
} from '@kleinkram/backend-common';
import { AccessGroupRights } from '@kleinkram/shared';
import { randomUUID } from 'node:crypto';
import {
    createMissionUsingPost,
    createProjectUsingPost,
} from '../utils/api-calls';
import { database } from '../utils/database-utilities';
import { createActionApiKey, setupDatabaseHooks } from '../utils/test-helpers';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from './utilities';

/** Status of a file listing made with the given credentials. */
const listFilesStatus = (headers: Record<string, string>): Promise<number> =>
    fetch(`${DEFAULT_URL}/files`, {
        method: 'GET',
        headers: {
            // eslint-disable-next-line @typescript-eslint/naming-convention
            'kleinkram-client-version': appVersion,
            ...headers,
        },
    }).then((response) => response.status);

const withHeader = (key: string): Record<string, string> => ({
    // eslint-disable-next-line @typescript-eslint/naming-convention
    'x-api-key': key,
});

const withCookie = (key: string): Record<string, string> => ({
    cookie: `clikey=${key}`,
});

describe('API key lookup', () => {
    setupDatabaseHooks();

    let owner: UserEntity;
    let missionUuid: string;

    beforeEach(async () => {
        ({ user: owner } = await generateAndFetchDatabaseUser(
            'internal',
            'user',
        ));
        const suffix = randomUUID().slice(0, 8);
        const projectUuid = await createProjectUsingPost(
            {
                name: `api_key_lookup_${suffix}`,
                description: 'API key lookup test project',
                requiredMetadataTypes: [],
                accessGroups: [
                    { userUuid: owner.uuid, rights: AccessGroupRights.READ },
                ],
            },
            owner,
        );
        missionUuid = await createMissionUsingPost(
            {
                name: `api_key_lookup_${suffix}`,
                projectUUID: projectUuid,
                metadata: {},
                ignoreMissingMetadata: true,
            },
            owner,
        );
    }, 60_000);

    const createKey = (): ReturnType<typeof createActionApiKey> =>
        createActionApiKey({
            missionUuid,
            userUuid: owner.uuid,
            rights: AccessGroupRights.READ,
        });

    test('should store only the digest and the display hint of a key', async () => {
        const key = await createKey();
        const stored = await database
            .getRepository(ApiKeyEntity)
            .createQueryBuilder('apikey')
            .addSelect('apikey.keyDigest')
            .where('apikey.uuid = :uuid', { uuid: key.uuid })
            .getOneOrFail();

        expect(key.apikey).toMatch(/^kka_[0-9A-Za-z]{36}$/);
        expect(stored.keyDigest.equals(apiKeyDigest(key.apikey))).toBe(true);
        expect(stored.displayHint).toBe(`kka_…${key.apikey.slice(-4)}`);
    });

    test('should accept a key in the x-api-key header', async () => {
        const key = await createKey();
        expect(await listFilesStatus(withHeader(key.apikey))).toBe(200);
    });

    test('should accept a key in the clikey cookie', async () => {
        const key = await createKey();
        expect(await listFilesStatus(withCookie(key.apikey))).toBe(200);
    });

    test('if a key is malformed, should answer 401', async () => {
        const key = await createKey();
        // one character changed: the checksum no longer matches
        const typo = `${key.apikey.slice(0, -1)}${key.apikey.endsWith('a') ? 'b' : 'a'}`;

        expect(await listFilesStatus(withHeader(typo))).toBe(401);
        expect(await listFilesStatus(withHeader('not-a-key'))).toBe(401);
    });

    test('if the key cookie holds JSON, should answer 401', async () => {
        const key = await createKey();
        // cookie-parser decodes `j:` values to JSON, here an array
        const cookie = `j:${encodeURIComponent(JSON.stringify([key.apikey]))}`;
        expect(await listFilesStatus(withCookie(cookie))).toBe(401);
    });

    test('if a well-formed key is unknown, should answer 401', async () => {
        const unknown = issueApiKey(ApiKeyPrefix.ACTION).plaintext;
        expect(await listFilesStatus(withHeader(unknown))).toBe(401);
    });

    test('if a key is revoked, should answer 401', async () => {
        const key = await createKey();
        await database
            .getRepository(ApiKeyEntity)
            .update({ uuid: key.uuid }, { deletedAt: new Date() });

        expect(await listFilesStatus(withHeader(key.apikey))).toBe(401);
    });

    test('should accept a legacy UUID key in any case', async () => {
        const key = await createKey();
        const legacy = randomUUID();
        await database
            .getRepository(ApiKeyEntity)
            .update(
                { uuid: key.uuid },
                { keyDigest: apiKeyDigest(legacy), displayHint: '…legacy' },
            );

        expect(await listFilesStatus(withHeader(legacy))).toBe(200);
        expect(await listFilesStatus(withHeader(legacy.toUpperCase()))).toBe(
            200,
        );
    });
});
