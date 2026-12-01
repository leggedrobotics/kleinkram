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

        const afterSecondUpload = await getFile();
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
        const file = await getFile();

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
            .findOneByOrFail({ uuid: pendingUuid });
        expect(pending.state).toBe(FileState.CANCELED);

        // the next attempt gets a version of its own
        expect(await newVersionStatus(user, missionUuid)).toBe(201);
    });

    test('should keep the older versions when the queue entry of the newest is deleted', async () => {
        const { user, missionUuid } = await setupTestEnvironment(
            'file-versions-queue@kleinkram.dev',
            'File Versions Queue User',
        );
        await uploadFile(user, 'test.bag', missionUuid);
        await uploadFile(user, 'test.bag', missionUuid, {
            newVersion: true,
            fixture: 'file2.bag',
        });
        const file = await getFile();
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

        const restored = await getFile();
        expect(restored.uuid).toBe(file.uuid);
        expect(restored.activeVersionUuid).toBe(file.uuid);
        expect(restored.versions).toHaveLength(1);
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
        const mission = await database
            .getRepository(MissionEntity)
            .findOneOrFail({
                where: { uuid: missionUuid },
                relations: { project: true },
            });
        const grant = async (rights: AccessGroupRights): Promise<void> => {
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

        await grant(AccessGroupRights.CREATE);
        expect(await newVersionStatus(other, missionUuid)).toBe(403);

        await grant(AccessGroupRights.WRITE);
        expect(await newVersionStatus(other, missionUuid)).toBe(201);
    });
});
