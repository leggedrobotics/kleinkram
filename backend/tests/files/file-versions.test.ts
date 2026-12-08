import type { FileEventsDto } from '@kleinkram/api-dto';
import {
    FileEntity,
    FileVersionEntity,
    IngestionJobEntity,
    MissionEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import {
    AccessGroupRights,
    FileEventType,
    FileState,
    QueueState,
} from '@kleinkram/shared';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../auth/utilities';
import { getAuthHeaders, uploadFile } from '../utils/api-calls';
import { database } from '../utils/database-utilities';
import {
    setupDatabaseHooks,
    setupTestEnvironment,
} from '../utils/test-helpers';

/**
 * A second upload of a file name is rejected by default; with `newVersion` it
 * is kept as a new version of the existing file, and both versions stay
 * individually downloadable.
 */
const getFile = async (): Promise<FileEntity> =>
    database.getRepository(FileEntity).findOneOrFail({
        where: { filename: 'test.bag' },
        relations: { versions: true },
    });

const waitForJob = async (jobUuid: string): Promise<void> => {
    const queue = database.getRepository(IngestionJobEntity);
    for (let attempt = 0; attempt < 60; attempt++) {
        const { state } = await queue.findOneByOrFail({ uuid: jobUuid });
        if (state >= QueueState.COMPLETED) return;
        await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error(`Job ${jobUuid} did not finish`);
};

/** A new version becomes current once it was read. */
const waitForCurrent = async (versionNumber: number): Promise<FileEntity> => {
    for (let attempt = 0; attempt < 60; attempt++) {
        const file = await getFile();
        if (file.activeVersion?.versionNumber === versionNumber) return file;
        await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error(`v${String(versionNumber)} did not become current`);
};

const requestNewVersion = (
    user: UserEntity,
    missionUuid: string,
): Promise<Response> =>
    fetch(`${DEFAULT_URL}/files/temporaryAccess`, {
        method: 'POST',
        headers: {
            ...getAuthHeaders(user),
            // eslint-disable-next-line @typescript-eslint/naming-convention
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({
            filenames: ['test.bag'],
            missionUUID: missionUuid,
            newVersion: true,
        }),
    });

const reserveNewVersion = async (
    user: UserEntity,
    missionUuid: string,
): Promise<string> => {
    const response = await requestNewVersion(user, missionUuid);
    expect(response.status).toBe(201);
    const { data } = (await response.json()) as {
        data: { fileUUID: string }[];
    };
    return data[0]?.fileUUID ?? '';
};

const newVersionStatus = async (
    user: UserEntity,
    missionUuid: string,
): Promise<number> => {
    const response = await requestNewVersion(user, missionUuid);
    return response.status;
};

const grantAccess = async (
    owner: UserEntity,
    other: UserEntity,
    missionUuid: string,
    rights: AccessGroupRights,
): Promise<void> => {
    const mission = await database.getRepository(MissionEntity).findOneOrFail({
        where: { uuid: missionUuid },
        relations: { project: true },
    });
    const response = await fetch(
        `${DEFAULT_URL}/projects/${mission.project?.uuid ?? ''}/users`,
        {
            method: 'POST',
            headers: {
                ...getAuthHeaders(owner),
                // eslint-disable-next-line @typescript-eslint/naming-convention
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ userUuid: other.uuid, rights }),
        },
    );
    expect(response.status).toBeLessThan(300);
};

const send = (
    user: UserEntity,
    method: string,
    path: string,
    body: unknown = {},
): Promise<Response> =>
    fetch(`${DEFAULT_URL}/files/${path}`, {
        method,
        headers: {
            ...getAuthHeaders(user),
            // eslint-disable-next-line @typescript-eslint/naming-convention
            'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
    });

/** `test.bag` with a second version, which is the current one. */
const setupTwoVersions = async (
    email: string,
): Promise<{ user: UserEntity; missionUuid: string; file: FileEntity }> => {
    const { user, missionUuid } = await setupTestEnvironment(
        email,
        'File Versions User',
    );
    await uploadFile(user, 'test.bag', missionUuid);
    const { uuid } = await getFile();
    const { uuid: jobUuid } = await database
        .getRepository(IngestionJobEntity)
        .findOneByOrFail({ identifier: uuid });
    await waitForJob(jobUuid);
    await uploadFile(user, 'test.bag', missionUuid, {
        newVersion: true,
        fixture: 'file2.bag',
    });
    return { user, missionUuid, file: await waitForCurrent(2) };
};

const statusOf = async (
    ...request: Parameters<typeof send>
): Promise<number> => {
    const response = await send(...request);
    return response.status;
};

describe('File versions', () => {
    jest.setTimeout(120_000);
    setupDatabaseHooks();

    test('should reject a second upload of the same name without newVersion', async () => {
        const { user, missionUuid } = await setupTestEnvironment(
            'file-versions-conflict@kleinkram.dev',
            'File Versions Conflict User',
        );

        await uploadFile(user, 'test.bag', missionUuid);

        const response = await fetch(`${DEFAULT_URL}/files/temporaryAccess`, {
            method: 'POST',
            headers: {
                ...getAuthHeaders(user),
                // eslint-disable-next-line @typescript-eslint/naming-convention
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                filenames: ['test.bag'],
                missionUUID: missionUuid,
            }),
        });

        expect(response.status).toBe(409);
    });

    test('should add a version, keep the old one and record an event with newVersion', async () => {
        const { user, missionUuid } = await setupTestEnvironment(
            'file-versions@kleinkram.dev',
            'File Versions User',
        );

        await uploadFile(user, 'test.bag', missionUuid);

        const afterFirstUpload = await getFile();
        expect(afterFirstUpload.versions).toHaveLength(1);
        // links and ids from before versions existed have to stay valid
        expect(afterFirstUpload.activeVersionUuid).toBe(afterFirstUpload.uuid);
        const firstVersionUuid = afterFirstUpload.activeVersionUuid;

        await uploadFile(user, 'test.bag', missionUuid, {
            newVersion: true,
            fixture: 'file2.bag',
        });

        const afterSecondUpload = await waitForCurrent(2);
        expect(afterSecondUpload.uuid).toBe(afterFirstUpload.uuid);
        expect(afterSecondUpload.versions).toHaveLength(2);
        expect(afterSecondUpload.activeVersionUuid).not.toBe(firstVersionUuid);
        expect(afterSecondUpload.activeVersion?.versionNumber).toBe(2);

        // the superseded version is untouched, not overwritten
        const firstVersion = await database
            .getRepository(FileVersionEntity)
            .findOneOrFail({ where: { uuid: firstVersionUuid ?? '' } });
        expect(firstVersion.versionNumber).toBe(1);
        expect(firstVersion.state).toBe(FileState.OK);

        const eventsResponse = await fetch(
            `${DEFAULT_URL}/files/${afterSecondUpload.uuid}/events`,
            { method: 'GET', headers: getAuthHeaders(user) },
        );
        expect(eventsResponse.status).toBe(200);

        const events = (await eventsResponse.json()) as FileEventsDto;
        const versionEvent = events.data.find(
            (event) => event.type === FileEventType.VERSION_UPLOADED,
        );
        expect(versionEvent).toBeDefined();
        expect(versionEvent?.details.versionNumber).toBe(2);
    });

    test('should download an older version by uuid', async () => {
        const { user, missionUuid } = await setupTestEnvironment(
            'file-versions-download@kleinkram.dev',
            'File Versions Download User',
        );

        await uploadFile(user, 'test.bag', missionUuid);
        const firstUpload = await getFile();
        const firstVersionUuid = firstUpload.activeVersionUuid;

        await uploadFile(user, 'test.bag', missionUuid, {
            newVersion: true,
            fixture: 'file2.bag',
        });
        const file = await waitForCurrent(2);

        const download = async (versionUuid?: string): Promise<string> => {
            const query = new URLSearchParams({
                expires: 'true',
                // eslint-disable-next-line @typescript-eslint/naming-convention
                preview_only: 'false',
                ...(versionUuid ? { versionUuid } : {}),
            });
            const response = await fetch(
                `${DEFAULT_URL}/files/${file.uuid}/download?${query.toString()}`,
                { method: 'GET', headers: getAuthHeaders(user) },
            );
            expect(response.status).toBe(200);
            const json = (await response.json()) as { url: string };
            return json.url;
        };

        const activeUrl = await download();
        const oldUrl = await download(firstVersionUuid ?? '');

        // the two versions are addressed as two distinct storage objects
        expect(activeUrl).toContain(file.activeVersionUuid ?? '');
        expect(oldUrl).toContain(firstVersionUuid ?? '');
        expect(activeUrl).not.toContain(firstVersionUuid ?? '');

        // and both of them are really there, not just addressable
        for (const url of [activeUrl, oldUrl]) {
            const stored = await fetch(url);
            expect(stored.status).toBe(200);
            const bytes = await stored.arrayBuffer();
            expect(bytes.byteLength).toBeGreaterThan(0);
        }
    });

    test('should not download a version of another file through this file', async () => {
        const { user, missionUuid } = await setupTestEnvironment(
            'file-versions-scope@kleinkram.dev',
            'File Versions Scope User',
        );

        await uploadFile(user, 'test.bag', missionUuid);
        await uploadFile(user, 'file1.bag', missionUuid);

        const files = database.getRepository(FileEntity);
        const target = await files.findOneOrFail({
            where: { filename: 'test.bag' },
        });
        const other = await files.findOneOrFail({
            where: { filename: 'file1.bag' },
        });

        const response = await fetch(
            `${DEFAULT_URL}/files/${target.uuid}/download` +
                `?expires=true&preview_only=false&versionUuid=${other.activeVersionUuid ?? ''}`,
            { method: 'GET', headers: getAuthHeaders(user) },
        );

        expect(response.status).toBe(404);
    });

    test('should keep resolving to the previous version until the upload is confirmed', async () => {
        const { user, missionUuid } = await setupTestEnvironment(
            'file-versions-pending@kleinkram.dev',
            'File Versions Pending User',
        );
        await uploadFile(user, 'test.bag', missionUuid);

        const pendingUuid = await reserveNewVersion(user, missionUuid);

        const file = await getFile();
        expect(pendingUuid).not.toBe(file.uuid);
        expect(file.activeVersionUuid).toBe(file.uuid);
        expect(file.state).toBe(FileState.OK);

        // a pending upload is not a version of the file yet
        const response = await fetch(`${DEFAULT_URL}/files/${file.uuid}`, {
            headers: getAuthHeaders(user),
        });
        const dto = (await response.json()) as { versions: unknown[] };
        expect(dto.versions).toHaveLength(1);

        // and a second one has to wait for it
        expect(await newVersionStatus(user, missionUuid)).toBe(409);
    });

    test('should leave the file as it is when the new version is canceled', async () => {
        const { user, missionUuid } = await setupTestEnvironment(
            'file-versions-cancel@kleinkram.dev',
            'File Versions Cancel User',
        );
        await uploadFile(user, 'test.bag', missionUuid);
        const pendingUuid = await reserveNewVersion(user, missionUuid);

        const canceled = await fetch(`${DEFAULT_URL}/files/uploads`, {
            method: 'DELETE',
            headers: {
                ...getAuthHeaders(user),
                // eslint-disable-next-line @typescript-eslint/naming-convention
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ uuids: [pendingUuid], missionUuid }),
        });
        expect(canceled.status).toBeLessThan(300);

        const file = await getFile();
        expect(file.state).toBe(FileState.OK);
        expect(file.activeVersionUuid).toBe(file.uuid);
        const pending = await database
            .getRepository(FileVersionEntity)
            .findOneOrFail({
                where: { fileUuid: file.uuid, versionNumber: 2 },
                withDeleted: true,
            });
        expect(pending.state).toBe(FileState.CANCELED);
        expect(pending.deletedAt).not.toBeNull();

        // the next attempt gets a version of its own
        expect(await newVersionStatus(user, missionUuid)).toBe(201);
    });

    test('should name the pending version of the file, so that it can be canceled', async () => {
        const { user, missionUuid } = await setupTestEnvironment(
            'file-versions-pending-dto@kleinkram.dev',
            'File Versions Pending DTO User',
        );
        await uploadFile(user, 'test.bag', missionUuid);
        await reserveNewVersion(user, missionUuid);
        const file = await getFile();
        const read = async (): Promise<{
            pendingVersion: {
                uuid: string;
                versionNumber: number;
                copying: boolean;
            } | null;
        }> => {
            const response = await fetch(`${DEFAULT_URL}/files/${file.uuid}`, {
                headers: getAuthHeaders(user),
            });
            return (await response.json()) as {
                pendingVersion: {
                    uuid: string;
                    versionNumber: number;
                    copying: boolean;
                } | null;
            };
        };

        const { pendingVersion } = await read();
        expect(pendingVersion?.versionNumber).toBe(2);
        expect(pendingVersion?.copying).toBe(false);

        const canceled = await fetch(`${DEFAULT_URL}/files/uploads`, {
            method: 'DELETE',
            headers: {
                ...getAuthHeaders(user),
                // eslint-disable-next-line @typescript-eslint/naming-convention
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                uuids: [pendingVersion?.uuid],
                missionUuid,
            }),
        });
        expect(canceled.status).toBe(200);
        const afterCancel = await read();
        expect(afterCancel.pendingVersion).toBeNull();
        expect(await newVersionStatus(user, missionUuid)).toBe(201);
    });

    test('should keep every version when the queue entry of the newest is deleted', async () => {
        const { user, missionUuid } = await setupTestEnvironment(
            'file-versions-queue@kleinkram.dev',
            'File Versions Queue User',
        );
        await uploadFile(user, 'test.bag', missionUuid);
        await uploadFile(user, 'test.bag', missionUuid, {
            newVersion: true,
            fixture: 'file2.bag',
        });
        const file = await waitForCurrent(2);
        expect(file.activeVersion?.versionNumber).toBe(2);

        const queue = database.getRepository(IngestionJobEntity);
        const job = await queue.findOneByOrFail({
            identifier: file.activeVersionUuid ?? '',
        });
        // the entry of a running job cannot be deleted
        await waitForJob(job.uuid);
        await queue.update(job.uuid, { state: QueueState.ERROR });
        const response = await fetch(`${DEFAULT_URL}/files/queue/${job.uuid}`, {
            method: 'DELETE',
            headers: {
                ...getAuthHeaders(user),
                // eslint-disable-next-line @typescript-eslint/naming-convention
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ missionUUID: missionUuid }),
        });
        expect(response.status).toBeLessThan(300);

        const after = await getFile();
        expect(after.activeVersionUuid).toBe(file.activeVersionUuid);
        expect(after.versions).toHaveLength(2);
    });

    test('should require write access to replace the content of a file', async () => {
        const { user: owner, missionUuid } = await setupTestEnvironment(
            'file-versions-owner@kleinkram.dev',
            'File Versions Owner',
        );
        await uploadFile(owner, 'test.bag', missionUuid);
        const { user: other } = await generateAndFetchDatabaseUser(
            'external',
            'user',
        );
        await grantAccess(owner, other, missionUuid, AccessGroupRights.CREATE);
        expect(await newVersionStatus(other, missionUuid)).toBe(403);

        await grantAccess(owner, other, missionUuid, AccessGroupRights.WRITE);
        expect(await newVersionStatus(other, missionUuid)).toBe(201);
    });

    test('should keep the current version when the new one cannot be read', async () => {
        const { user, missionUuid } = await setupTestEnvironment(
            'file-versions-corrupted@kleinkram.dev',
            'File Versions Corrupted User',
        );
        await uploadFile(user, 'test.bag', missionUuid);
        await uploadFile(user, 'test.bag', missionUuid, {
            newVersion: true,
            fixture: 'config.yaml',
        });
        const versions = database.getRepository(FileVersionEntity);
        let newest: FileVersionEntity | null = null;
        for (let attempt = 0; attempt < 60; attempt++) {
            newest = await versions.findOneBy({ versionNumber: 2 });
            if (newest?.inactiveSince) break;
            await new Promise((resolve) => setTimeout(resolve, 500));
        }
        expect(newest?.state).toBe(FileState.CORRUPTED);
        const file = await getFile();
        expect(file.activeVersionUuid).toBe(file.uuid);
        expect(file.state).toBe(FileState.OK);
    });

    test('should restore an older version as a new one', async () => {
        const { user, file } = await setupTwoVersions(
            'file-versions-restore@kleinkram.dev',
        );
        const first = await database
            .getRepository(FileVersionEntity)
            .findOneOrFail({
                where: { uuid: file.uuid },
                relations: { topics: true },
            });
        const response = await send(
            user,
            'POST',
            `${file.uuid}/versions/${file.uuid}/restore`,
        );
        expect(response.status).toBe(201);

        const restored = await getFile();
        expect(restored.versions).toHaveLength(3);
        expect(restored.activeVersion?.versionNumber).toBe(3);
        expect(restored.hash).toBe(first.hash);
        expect(restored.size).toBe(first.size);
        const topics = await database
            .getRepository(FileVersionEntity)
            .findOneOrFail({
                where: { uuid: restored.storageUuid },
                relations: { topics: true },
            });
        expect(topics.topics).toHaveLength(first.topics?.length ?? -1);

        const download = await fetch(
            `${DEFAULT_URL}/files/${file.uuid}/download?expires=true&preview_only=true`,
            { headers: getAuthHeaders(user) },
        );
        const { url } = (await download.json()) as { url: string };
        const stored = await fetch(url);
        const bytes = await stored.arrayBuffer();
        expect(bytes.byteLength).toBe(first.size);

        // the current version cannot be restored
        const again = await send(
            user,
            'POST',
            `${file.uuid}/versions/${restored.storageUuid}/restore`,
        );
        expect(again.status).toBe(409);
    });

    test('should keep a version forever and only delete it after that', async () => {
        const { user, file } = await setupTwoVersions(
            'file-versions-keep@kleinkram.dev',
        );
        const path = `${file.uuid}/versions/${file.uuid}`;
        const read = async (): Promise<Record<string, unknown>> => {
            const response = await fetch(`${DEFAULT_URL}/files/${file.uuid}`, {
                headers: getAuthHeaders(user),
            });
            const { versions } = (await response.json()) as {
                versions: Record<string, unknown>[];
            };
            return versions.find((v) => v.uuid === file.uuid) ?? {};
        };
        const before = await read();
        expect(before.expiresAt).toBeTruthy();
        expect(before.author).toMatchObject({ uuid: user.uuid });

        const keep = (keepForever: unknown): Promise<number> =>
            statusOf(user, 'PUT', `${path}/keep`, { keepForever });
        // not read as true
        expect(await keep('false')).toBe(400);
        expect(await keep(true)).toBe(200);
        const kept = await read();
        expect(kept.keepForever).toBe(true);
        expect(kept.expiresAt).toBeNull();
        expect(await statusOf(user, 'DELETE', path)).toBe(409);

        expect(await keep(false)).toBe(200);
        expect(await statusOf(user, 'DELETE', path)).toBe(200);
        const after = await getFile();
        expect(after.versions).toHaveLength(1);
        // the current version cannot be deleted
        const current = await send(
            user,
            'DELETE',
            `${file.uuid}/versions/${file.storageUuid}`,
        );
        expect(current.status).toBe(409);
    });

    test('should require write access to restore and delete access to delete a version', async () => {
        const { user, missionUuid, file } = await setupTwoVersions(
            'file-versions-rights@kleinkram.dev',
        );
        const { user: other } = await generateAndFetchDatabaseUser(
            'external',
            'user',
        );
        const path = `${file.uuid}/versions/${file.uuid}`;

        await grantAccess(user, other, missionUuid, AccessGroupRights.CREATE);
        expect(await statusOf(other, 'POST', `${path}/restore`)).toBe(403);
        expect(
            await statusOf(other, 'PUT', `${path}/keep`, { keepForever: true }),
        ).toBe(403);

        await grantAccess(user, other, missionUuid, AccessGroupRights.WRITE);
        expect(await statusOf(other, 'DELETE', path)).toBe(403);
        expect(await statusOf(other, 'POST', `${path}/restore`)).toBe(201);

        await grantAccess(user, other, missionUuid, AccessGroupRights.DELETE);
        expect(await statusOf(other, 'DELETE', path)).toBe(200);
    });

    test('should not change a version of another file through this file', async () => {
        const { user, missionUuid, file } = await setupTwoVersions(
            'file-versions-other@kleinkram.dev',
        );
        await uploadFile(user, 'file1.bag', missionUuid);
        const other = await database
            .getRepository(FileEntity)
            .findOneByOrFail({ filename: 'file1.bag' });
        const path = `${file.uuid}/versions/${other.storageUuid}`;
        expect(await statusOf(user, 'POST', `${path}/restore`)).toBe(404);
        expect(await statusOf(user, 'DELETE', path)).toBe(404);
    });
});
