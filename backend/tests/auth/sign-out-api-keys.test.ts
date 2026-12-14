import { appVersion } from '@/app-version';
import type {
    CreatedPersonalApiKeyDto,
    SignedOutDto,
} from '@kleinkram/api-dto';
import {
    ApiKeyEntity,
    AuthEventEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import { SystemEventEntity } from '@kleinkram/backend-common/entities/system/system-event.entity';
import {
    AccessGroupRights,
    AuthEventType,
    SystemEventType,
} from '@kleinkram/shared';
import { randomUUID } from 'node:crypto';
import {
    createMissionUsingPost,
    createProjectUsingPost,
    getAuthHeaders,
} from '../utils/api-calls';
import { database } from '../utils/database-utilities';
import {
    createActionApiKey,
    runDuringKeyRename,
    setupDatabaseHooks,
} from '../utils/test-helpers';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from './utilities';

const DAY_MS = 24 * 60 * 60 * 1000;

const keyHeaders = (key: string): Record<string, string> => ({
    // eslint-disable-next-line @typescript-eslint/naming-convention
    'kleinkram-client-version': appVersion,
    // eslint-disable-next-line @typescript-eslint/naming-convention
    'x-api-key': key,
});

const post = async (
    path: string,
    headers: Record<string, string>,
    body?: unknown,
): Promise<Response> =>
    fetch(`${DEFAULT_URL}${path}`, {
        method: 'POST',
        headers: {
            ...headers,
            ...(body === undefined
                ? {}
                : // eslint-disable-next-line @typescript-eslint/naming-convention
                  { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
    });

const createPersonalKey = async (
    user: UserEntity,
): Promise<CreatedPersonalApiKeyDto> => {
    const response = await post('/api-keys', getAuthHeaders(user), {
        name: 'laptop',
        expiresAt: new Date(Date.now() + 30 * DAY_MS).toISOString(),
        rights: AccessGroupRights.READ,
        allProjects: true,
    });
    expect(response.status).toBe(201);
    return (await response.json()) as CreatedPersonalApiKeyDto;
};

const filesStatus = async (key: string): Promise<number> => {
    const response = await fetch(`${DEFAULT_URL}/files`, {
        headers: keyHeaders(key),
    });
    return response.status;
};

describe('Sign out with personal API keys', () => {
    setupDatabaseHooks();

    let admin: UserEntity;
    let owner: UserEntity;
    let missionUuid: string;

    beforeEach(async () => {
        ({ user: admin } = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        ));
        ({ user: owner } = await generateAndFetchDatabaseUser(
            'internal',
            'user',
        ));
        const suffix = randomUUID().slice(0, 8);
        const projectUuid = await createProjectUsingPost(
            {
                name: `sign_out_keys_${suffix}`,
                description: 'Sign-out test project',
                requiredMetadataTypes: [],
                accessGroups: [
                    { userUuid: owner.uuid, rights: AccessGroupRights.READ },
                ],
            },
            owner,
        );
        missionUuid = await createMissionUsingPost(
            {
                name: `sign_out_keys_${suffix}`,
                projectUUID: projectUuid,
                metadata: {},
                ignoreMissingMetadata: true,
            },
            owner,
        );
    }, 60_000);

    const adminSignOut = (body?: unknown): Promise<Response> =>
        post(
            `/users/${owner.uuid}/sessions/revoke`,
            getAuthHeaders(admin),
            body,
        );

    test('if an admin signs a user out with revokeApiKeys, should revoke the personal keys of the user', async () => {
        const first = await createPersonalKey(owner);
        const second = await createPersonalKey(owner);

        const response = await adminSignOut({ revokeApiKeys: true });
        expect(response.status).toBe(200);
        const result = (await response.json()) as SignedOutDto;
        expect(result.apiKeyCount).toBe(2);

        expect(await filesStatus(first.key)).toBe(401);
        expect(await filesStatus(second.key)).toBe(401);
    });

    test('if a rename of a personal key of the user runs at the same time, should finish both', async () => {
        const created = await createPersonalKey(owner);

        const outcome = await runDuringKeyRename(
            { uuid: created.apiKey.uuid, ownerUuid: owner.uuid },
            () => adminSignOut({ revokeApiKeys: true }),
        );

        expect(outcome).not.toHaveProperty('error');
        expect('result' in outcome && outcome.result.status).toBe(200);
        expect(await filesStatus(created.key)).toBe(401);
    });

    test('if an admin signs a user out without revokeApiKeys, should keep the personal keys working', async () => {
        const created = await createPersonalKey(owner);

        const response = await adminSignOut();
        expect(response.status).toBe(200);
        expect(((await response.json()) as SignedOutDto).apiKeyCount).toBe(0);

        expect(await filesStatus(created.key)).toBe(200);
    });

    test('if an admin revokes the personal keys of a user, should keep the action keys working', async () => {
        const actionKey = await createActionApiKey({
            missionUuid,
            userUuid: owner.uuid,
            rights: AccessGroupRights.READ,
        });

        const response = await adminSignOut({ revokeApiKeys: true });
        expect(response.status).toBe(200);

        expect(await filesStatus(actionKey.apikey)).toBe(200);
        const stored = await database
            .getRepository(ApiKeyEntity)
            .findOneOrFail({ where: { uuid: actionKey.uuid } });
        expect(stored.deletedAt).toBeFalsy();
    });

    test('if an admin revokes the personal keys of a user, should not touch the keys of others', async () => {
        const adminKey = await createPersonalKey(admin);

        await adminSignOut({ revokeApiKeys: true });

        expect(await filesStatus(adminKey.key)).toBe(200);
    });

    test('if revokeApiKeys is the string "false", should answer 400 and revoke nothing', async () => {
        const created = await createPersonalKey(owner);

        const response = await adminSignOut({ revokeApiKeys: 'false' });
        expect(response.status).toBe(400);

        expect(await filesStatus(created.key)).toBe(200);
    });

    test('if an admin revokes the personal keys of a user, should record each key with its owner and the count', async () => {
        const created = await createPersonalKey(owner);

        await adminSignOut({ revokeApiKeys: true });

        const revoked = await database.getRepository(SystemEventEntity).find({
            where: { type: SystemEventType.API_KEY_REVOKED },
            relations: { actor: true },
        });
        expect(revoked).toHaveLength(1);
        expect(revoked[0]?.actor?.uuid).toBe(admin.uuid);
        expect(revoked[0]?.details).toMatchObject({
            apiKeyUuid: created.apiKey.uuid,
            userUuid: owner.uuid,
        });

        const signOut = await database
            .getRepository(AuthEventEntity)
            .findOneOrFail({ where: { type: AuthEventType.SESSIONS_REVOKED } });
        expect(signOut.details).toMatchObject({
            reason: 'admin',
            apiKeyCount: 1,
        });
    });

    test('if users sign out their other sessions with revokeApiKeys, should revoke their personal keys and keep this session', async () => {
        const created = await createPersonalKey(owner);

        const response = await post(
            '/users/me/sessions/revoke-others',
            getAuthHeaders(owner),
            { revokeApiKeys: true },
        );
        expect(response.status).toBe(200);
        expect(((await response.json()) as SignedOutDto).apiKeyCount).toBe(1);

        expect(await filesStatus(created.key)).toBe(401);
        const me = await fetch(`${DEFAULT_URL}/users/me`, {
            headers: getAuthHeaders(owner),
        });
        expect(me.status).toBe(200);
    });
});
