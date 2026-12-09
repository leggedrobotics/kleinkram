import { appVersion } from '@/app-version';
import {
    DeleteObjectCommand,
    PutObjectCommand,
    S3Client,
} from '@aws-sdk/client-s3';
import {
    ActionEntity,
    FileEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import {
    buildFile,
    insertFile,
} from '@kleinkram/backend-common/entities/file/file-version.helpers';
import {
    confirmVersion,
    reserveVersion,
    settleVersion,
} from '@kleinkram/backend-common/entities/file/file-version.transitions';
import environment from '@kleinkram/backend-common/environment';
import { AccessGroupRights, FileState, FileType } from '@kleinkram/shared';
import { randomUUID } from 'node:crypto';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../auth/utilities';
import {
    createMissionUsingPost,
    createProjectUsingPost,
    getAuthHeaders,
} from '../utils/api-calls';
import { database } from '../utils/database-utilities';
import { createActionApiKey, setupDatabaseHooks } from '../utils/test-helpers';

const s3Client = new S3Client({
    endpoint: `http://${environment.S3_ENDPOINT || 'localhost'}:9000`,
    forcePathStyle: true,
    region: 'us-east-1',
    credentials: {
        accessKeyId: environment.S3_ACCESS_KEY,
        secretAccessKey: environment.S3_SECRET_KEY,
    },
});

/** Objects the tests stored, deleted after each test. */
const storedKeys: string[] = [];

const putObject = async (key: string, size: number): Promise<void> => {
    storedKeys.push(key);
    await s3Client.send(
        new PutObjectCommand({
            Bucket: environment.S3_DATA_BUCKET_NAME,
            Key: key,
            Body: Buffer.alloc(size),
        }),
    );
};

/** A file whose bytes are in storage, so a download link can be issued. */
const createStoredFile = async (
    missionUuid: string,
    creatorUuid: string,
    size: number,
): Promise<FileEntity> => {
    const file = await insertFile(
        database.manager,
        buildFile({
            filename: `audit_${randomUUID().slice(0, 8)}.bag`,
            mission: { uuid: missionUuid },
            creator: { uuid: creatorUuid },
            date: new Date(),
            type: FileType.BAG,
            size,
            state: FileState.OK,
        }),
    );
    await putObject(file.storageUuid, size);
    return file;
};

/** Makes a new version of this size the current one. */
const addVersion = async (file: FileEntity, size: number): Promise<void> => {
    const manager = database.manager;
    const version = await reserveVersion(manager, file.uuid, {
        type: FileType.BAG,
    });
    await putObject(version.uuid, size);
    await confirmVersion(manager, version, { size });
    expect(await settleVersion(manager, version.uuid)).toBe(true);
};

interface AuditLogEntry {
    method: string;
    url: string;
    message?: string;
}

const request = (
    path: string,
    headers: Record<string, string>,
): Promise<Response> =>
    fetch(`${DEFAULT_URL}${path}`, {
        method: 'GET',
        headers: {
            // eslint-disable-next-line @typescript-eslint/naming-convention
            'kleinkram-client-version': appVersion,
            ...headers,
        },
    });

const readAuditLog = async (actionUuid: string): Promise<AuditLogEntry[]> => {
    const action = await database
        .getRepository(ActionEntity)
        .findOneByOrFail({ uuid: actionUuid });
    return (action.auditLogs ?? []) as AuditLogEntry[];
};

/** The entries are written after the response, so wait for them. */
const waitForAuditLog = async (
    actionUuid: string,
    count: number,
): Promise<AuditLogEntry[]> => {
    const deadline = Date.now() + 10_000;
    let entries = await readAuditLog(actionUuid);
    while (entries.length < count && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        entries = await readAuditLog(actionUuid);
    }
    return entries;
};

describe('Action audit log', () => {
    setupDatabaseHooks();

    afterEach(async () => {
        const keys = storedKeys.splice(0);
        await Promise.all(
            keys.map((key) =>
                s3Client.send(
                    new DeleteObjectCommand({
                        Bucket: environment.S3_DATA_BUCKET_NAME,
                        Key: key,
                    }),
                ),
            ),
        );
    });

    let owner: UserEntity;
    let projectUuid: string;
    let missionUuid: string;
    let key: string;
    let actionUuid: string;

    beforeEach(async () => {
        ({ user: owner } = await generateAndFetchDatabaseUser(
            'internal',
            'user',
        ));
        const suffix = randomUUID().slice(0, 8);
        projectUuid = await createProjectUsingPost(
            {
                name: `audit_log_${suffix}`,
                description: 'Action audit log test project',
                requiredMetadataTypes: [],
                accessGroups: [
                    { userUuid: owner.uuid, rights: AccessGroupRights.READ },
                ],
            },
            owner,
        );
        missionUuid = await createMissionUsingPost(
            {
                name: `audit_log_${suffix}`,
                projectUUID: projectUuid,
                metadata: {},
                ignoreMissingMetadata: true,
            },
            owner,
        );
        const apiKey = await createActionApiKey({
            missionUuid,
            userUuid: owner.uuid,
            rights: AccessGroupRights.READ,
        });
        key = apiKey.apikey;
        actionUuid = apiKey.action?.uuid ?? '';
    }, 60_000);

    test('should record a request made with the key in the x-api-key header', async () => {
        // eslint-disable-next-line @typescript-eslint/naming-convention
        const response = await request('/files', { 'x-api-key': key });
        expect(response.status).toBe(200);

        const entries = await waitForAuditLog(actionUuid, 1);
        expect(entries).toEqual([
            { method: 'GET', url: '/files', message: '' },
        ]);
    }, 20_000);

    test('should record a request made with the key in the clikey cookie', async () => {
        const response = await request('/files', { cookie: `clikey=${key}` });
        expect(response.status).toBe(200);

        const entries = await waitForAuditLog(actionUuid, 1);
        expect(entries.map((entry) => entry.url)).toEqual(['/files']);
    }, 20_000);

    test('if a request has no API key, should record nothing', async () => {
        const response = await request('/files', getAuthHeaders(owner));
        expect(response.status).toBe(200);

        // give a stray write the time it would need
        await new Promise((resolve) => setTimeout(resolve, 1000));
        expect(await readAuditLog(actionUuid)).toEqual([]);
    }, 20_000);

    test('should keep every entry of concurrent requests', async () => {
        const count = 20;
        const responses = await Promise.all(
            Array.from({ length: count }, (_, index) =>
                request(`/files?take=${String(index + 1)}`, {
                    cookie: `clikey=${key}`,
                }),
            ),
        );
        expect(responses.every((response) => response.status === 200)).toBe(
            true,
        );

        const entries = await waitForAuditLog(actionUuid, count);
        expect(entries).toHaveLength(count);
        expect(new Set(entries.map((entry) => entry.url)).size).toBe(count);
    }, 20_000);

    test('should record the size of a downloaded file', async () => {
        const file = await createStoredFile(missionUuid, owner.uuid, 4096);

        const response = await request(
            `/files/${file.uuid}/download?expires=true&preview_only=false`,
            // eslint-disable-next-line @typescript-eslint/naming-convention
            { 'x-api-key': key },
        );
        expect(response.status).toBe(200);

        const entries = await waitForAuditLog(actionUuid, 1);
        expect(entries[0]?.message).toBe('Downloaded 4096');
    }, 20_000);

    test('should record the size of the version a download asked for', async () => {
        const file = await createStoredFile(missionUuid, owner.uuid, 4096);
        const firstVersionUuid = file.storageUuid;
        await addVersion(file, 512);

        const response = await request(
            `/files/${file.uuid}/download?expires=true&preview_only=false&versionUuid=${firstVersionUuid}`,
            // eslint-disable-next-line @typescript-eslint/naming-convention
            { 'x-api-key': key },
        );
        expect(response.status).toBe(200);

        const entries = await waitForAuditLog(actionUuid, 1);
        expect(entries[0]?.message).toBe('Downloaded 4096');
    }, 20_000);

    test('if the download of a file outside the mission is denied, should record the request without its size', async () => {
        const otherMissionUuid = await createMissionUsingPost(
            {
                name: `audit_log_other_${randomUUID().slice(0, 8)}`,
                projectUUID: projectUuid,
                metadata: {},
                ignoreMissingMetadata: true,
            },
            owner,
        );
        const file = await createStoredFile(otherMissionUuid, owner.uuid, 4096);

        const response = await request(
            `/files/${file.uuid}/download?expires=true&preview_only=false`,
            // eslint-disable-next-line @typescript-eslint/naming-convention
            { 'x-api-key': key },
        );
        expect(response.status).toBe(403);

        const entries = await waitForAuditLog(actionUuid, 1);
        expect(entries).toEqual([
            {
                method: 'GET',
                url: `/files/${file.uuid}/download?expires=true&preview_only=false`,
                message: '',
            },
        ]);
    }, 20_000);
});
