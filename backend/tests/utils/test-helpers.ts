import {
    ActionEntity,
    ActionTemplateEntity,
    ApiKeyEntity,
    ApiKeyPrefix,
    issueApiKey,
    UserEntity,
} from '@kleinkram/backend-common';
import { WorkerEntity } from '@kleinkram/backend-common/entities/worker/worker.entity';
import {
    AccessGroupRights,
    ActionState,
    KeyTypes,
    UserRole,
} from '@kleinkram/shared';
import { randomUUID } from 'node:crypto';
import { createMissionUsingPost, createProjectUsingPost } from './api-calls';
import {
    clearAllData,
    database,
    getUserFromDatabase,
    mockDatabaseUser,
} from './database-utilities';

export const setupDatabaseHooks = () => {
    beforeAll(async () => {
        // Wait for Loki to be ready if running against full Docker environment
        for (let index = 0; index < 20; index++) {
            try {
                const response = await fetch('http://127.0.0.1:3100/ready');
                if (response.status === 200 || response.status === 201) {
                    break;
                }
            } catch {
                // Ignore network errors while Loki is booting
            }
            await new Promise((resolve) => setTimeout(resolve, 1000));
        }

        await database.initialize();
        await clearAllData();
    }, 30_000);

    beforeEach(clearAllData);

    afterAll(async () => {
        await database.destroy();
    });
};

export const setupTestEnvironment = async (
    email = 'test@leggedrobotics.com',
    username = 'Test Env User',
    role = UserRole.ADMIN,
) => {
    const userId = await mockDatabaseUser(email, username, role);
    const user = await getUserFromDatabase(userId);
    const projectUuid = await createProjectUsingPost(
        {
            name: 'test_project',
            description: 'desc',
            requiredMetadataTypes: [],
        },
        user,
    );
    const missionUuid = await createMissionUsingPost(
        {
            name: 'test_mission',
            projectUUID: projectUuid,
            metadata: {},
            ignoreMissingMetadata: true,
        },
        user,
    );
    return { user, projectUuid, missionUuid };
};

export const createMockWorker = async (identifier = 'test-worker') => {
    const workerRepo = database.getRepository(WorkerEntity);
    const worker = workerRepo.create({
        // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
        identifier: `${identifier}-${Date.now()}`,
        hostname: 'test-host',
        cpuCores: 8,
        cpuMemory: 16,
        gpuMemory: 0,
        cpuModel: 'Test CPU',
        storage: 1000,
        lastSeen: new Date(),
        reachable: true,
    });
    await workerRepo.save(worker);
    return worker;
};

/**
 * Creates an ACTION API key the way the queue consumer does: bound to an
 * action that is still running. The API rejects action keys whose action is
 * missing or finished, so a bare key would not authenticate.
 */
export const createActionApiKey = async (options: {
    missionUuid: string;
    userUuid: string;
    rights: AccessGroupRights;
    state?: ActionState;
}): Promise<ApiKeyEntity & { apikey: string }> => {
    const user = { uuid: options.userUuid } as UserEntity;

    const template = await database.getRepository(ActionTemplateEntity).save(
        database.getRepository(ActionTemplateEntity).create({
            // eslint-disable-next-line @typescript-eslint/naming-convention
            image_name: 'rslethz/action:test',
            name: `api-key-template-${randomUUID()}`,
            creator: user,
            cpuCores: 1,
            cpuMemory: 1,
            gpuMemory: 0,
            maxRuntime: 1,
            accessRights: options.rights,
        }),
    );

    const action = await database.getRepository(ActionEntity).save(
        database.getRepository(ActionEntity).create({
            mission: { uuid: options.missionUuid },
            creator: user,
            template,
            state: options.state ?? ActionState.PROCESSING,
        }),
    );

    const apiKeyRepository = database.getRepository(ApiKeyEntity);
    const issued = issueApiKey(ApiKeyPrefix.ACTION);
    const saved = await apiKeyRepository.save(
        apiKeyRepository.create({
            keyDigest: issued.keyDigest,
            displayHint: issued.displayHint,
            // eslint-disable-next-line @typescript-eslint/naming-convention
            key_type: KeyTypes.ACTION,
            mission: { uuid: options.missionUuid },
            action,
            rights: options.rights,
            user,
        }),
    );
    // the plaintext is not stored, so the caller gets it next to the entity
    return Object.assign(saved, { apikey: issued.plaintext });
};

/** Waits until some query waits for a row lock. */
export const waitForBlockedQuery = async (): Promise<void> => {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
        const rows = (await database.query(
            'SELECT 1 FROM pg_locks WHERE NOT granted',
        )) as unknown[];
        if (rows.length > 0) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error('no query waited for the lock');
};

/**
 * Runs `action` while another transaction takes the locks of a rename of the
 * API key: first the row of the key, then, once `action` waits, the key share
 * lock on the owner that the insert of its audit event needs.
 *
 * @returns the outcome of `action`, or the error of the lock on the owner
 */
export const runDuringKeyRename = async <T>(
    key: { uuid: string; ownerUuid: string },
    action: () => Promise<T>,
): Promise<{ result: T } | { error: unknown }> => {
    const rename = database.createQueryRunner();
    await rename.connect();
    await rename.startTransaction();
    try {
        await rename.query(
            'SELECT uuid FROM apikey WHERE uuid = $1 FOR UPDATE',
            [key.uuid],
        );
        const outcome = action()
            .then((result): { result: T } | { error: unknown } => ({ result }))
            .catch((error: unknown) => ({ error }));
        await Promise.race([waitForBlockedQuery(), outcome]);
        try {
            await rename.query(
                'SELECT uuid FROM "user" WHERE uuid = $1 FOR KEY SHARE',
                [key.ownerUuid],
            );
        } catch (error: unknown) {
            await rename.rollbackTransaction();
            await outcome;
            return { error };
        }
        await rename.commitTransaction();
        return await outcome;
    } finally {
        if (rename.isTransactionActive) await rename.rollbackTransaction();
        await rename.release();
    }
};
