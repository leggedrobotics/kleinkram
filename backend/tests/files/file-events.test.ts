import { appVersion } from '@/app-version';
import type {
    CreatedPersonalApiKeyDto,
    FileEventDto,
    FileEventsDto,
} from '@kleinkram/api-dto';
import {
    FileAuditService,
    FileEntity,
    FileEventEntity,
    MissionEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import {
    buildFile,
    insertFile,
} from '@kleinkram/backend-common/entities/file/file-version.helpers';
import {
    AccessGroupRights,
    FileEventType,
    FileState,
    FileType,
} from '@kleinkram/shared';
import { isIP } from 'node:net';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../auth/utilities';
import {
    createMissionUsingPost,
    createProjectUsingPost,
    getAuthHeaders,
} from '../utils/api-calls';
import { database } from '../utils/database-utilities';
import {
    createActionApiKey,
    setupDatabaseHooks,
    setupTestEnvironment,
} from '../utils/test-helpers';

const USER_AGENT = 'file-events-test/1.0';

const send = (
    user: UserEntity,
    method: string,
    path: string,
    body: unknown,
): Promise<Response> =>
    fetch(`${DEFAULT_URL}${path}`, {
        method,
        headers: {
            ...getAuthHeaders(user),
            // eslint-disable-next-line @typescript-eslint/naming-convention
            'Content-Type': 'application/json',
            // eslint-disable-next-line @typescript-eslint/naming-convention
            'User-Agent': USER_AGENT,
        },
        body: JSON.stringify(body),
    });

const keyHeaders = (key: string): Record<string, string> => ({
    // eslint-disable-next-line @typescript-eslint/naming-convention
    'x-api-key': key,
    // eslint-disable-next-line @typescript-eslint/naming-convention
    'kleinkram-client-version': appVersion,
});

const getEvents = async (
    user: UserEntity,
    fileUuid: string,
    headers: Record<string, string> = getAuthHeaders(user),
): Promise<FileEventDto[]> => {
    const response = await fetch(`${DEFAULT_URL}/files/${fileUuid}/events`, {
        headers,
    });
    expect(response.status).toBe(200);
    const { data } = (await response.json()) as FileEventsDto;
    return data;
};

const getMove = async (
    user: UserEntity,
    fileUuid: string,
    headers?: Record<string, string>,
): Promise<FileEventDto | undefined> => {
    const events = await getEvents(user, fileUuid, headers);
    return events.find(({ type }) => type === FileEventType.MOVED);
};

/** A file moved from a mission in one project into one of another. */
const setupMovedFile = async (): Promise<{
    owner: UserEntity;
    reader: UserEntity;
    file: FileEntity;
    sourceUuid: string;
    projectUuid: string;
}> => {
    const { user: owner, missionUuid: sourceUuid } = await setupTestEnvironment(
        'file-events@kleinkram.dev',
        'File Events User',
    );
    const projectUuid = await createProjectUsingPost(
        { name: 'shared_project', description: 'd', requiredMetadataTypes: [] },
        owner,
    );
    const targetUuid = await createMissionUsingPost(
        {
            name: 'target_mission',
            projectUUID: projectUuid,
            metadata: {},
            ignoreMissingMetadata: true,
        },
        owner,
    );
    const file = await insertFile(
        database.manager,
        buildFile({
            filename: 'moved.yaml',
            mission: { uuid: sourceUuid },
            creator: { uuid: owner.uuid },
            date: new Date(),
            type: FileType.YAML,
            size: 1,
            state: FileState.OK,
        }),
    );
    const moved = await send(owner, 'PATCH', '/files', {
        fileUUIDs: [file.uuid],
        missionUUID: targetUuid,
    });
    expect(moved.status).toBe(200);

    const { user: reader } = await generateAndFetchDatabaseUser(
        'external',
        'user',
    );
    const granted = await send(
        owner,
        'POST',
        `/projects/${projectUuid}/users`,
        { userUuid: reader.uuid, rights: AccessGroupRights.READ },
    );
    expect(granted.status).toBeLessThan(300);
    return { owner, reader, file, sourceUuid, projectUuid };
};

describe('File events', () => {
    setupDatabaseHooks();

    test('should name the missions of a move', async () => {
        const { owner, file } = await setupMovedFile();
        const move = await getMove(owner, file.uuid);
        expect(move?.fromMission).toEqual({
            missionName: 'test_mission',
            projectName: 'test_project',
        });
        expect(move?.toMission).toEqual({
            missionName: 'target_mission',
            projectName: 'shared_project',
        });
    });

    test('should not name a mission the reader has no access to', async () => {
        const { reader, file } = await setupMovedFile();
        const move = await getMove(reader, file.uuid);
        expect(move?.fromMission).toBeUndefined();
        expect(move?.toMission?.missionName).toBe('target_mission');
    });

    test('should mark a mission that was deleted', async () => {
        const { owner, file, sourceUuid } = await setupMovedFile();
        await database
            .getRepository(MissionEntity)
            .softDelete({ uuid: sourceUuid });
        const move = await getMove(owner, file.uuid);
        expect(move?.fromMission).toEqual({
            missionName: null,
            projectName: null,
        });
    });

    test('should record the IP address and user agent of the request that caused an event', async () => {
        const { owner, file } = await setupMovedFile();
        const move = await getMove(owner, file.uuid);
        expect(move?.userAgent).toBe(USER_AGENT);
        expect(isIP(move?.ipAddress ?? '')).not.toBe(0);
    });

    test('should show an admin the IP address and user agent of every event', async () => {
        const { file } = await setupMovedFile();
        const { user: admin } = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        );
        const move = await getMove(admin, file.uuid);
        expect(move?.userAgent).toBe(USER_AGENT);
        expect(isIP(move?.ipAddress ?? '')).not.toBe(0);
    });

    test("if the reader is neither an admin nor the actor, should hide the event's IP address and user agent", async () => {
        const { reader, file } = await setupMovedFile();
        const move = await getMove(reader, file.uuid);
        expect(move).toBeDefined();
        expect(move).not.toHaveProperty('ipAddress');
        expect(move).not.toHaveProperty('userAgent');
    });

    test("if an action launched by an admin reads the log, should hide every event's IP address and user agent", async () => {
        const { file } = await setupMovedFile();
        const { user: admin } = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        );
        const { mission } = await database
            .getRepository(FileEntity)
            .findOneOrFail({
                where: { uuid: file.uuid },
                relations: { mission: true },
            });
        const key = await createActionApiKey({
            missionUuid: mission?.uuid ?? '',
            userUuid: admin.uuid,
            rights: AccessGroupRights.READ,
        });

        const move = await getMove(admin, file.uuid, keyHeaders(key.apikey));
        expect(move).toBeDefined();
        expect(move).not.toHaveProperty('ipAddress');
        expect(move).not.toHaveProperty('userAgent');
    });

    test("if an admin reads with a personal API key, should hide other users' IP addresses and user agents", async () => {
        const { owner, file, projectUuid } = await setupMovedFile();
        const { user: admin } = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        );
        // a personal key leaves out admin rights, so the admin needs a grant
        const granted = await send(
            owner,
            'POST',
            `/projects/${projectUuid}/users`,
            { userUuid: admin.uuid, rights: AccessGroupRights.READ },
        );
        expect(granted.status).toBeLessThan(300);
        const created = await send(admin, 'POST', '/api-keys', {
            name: 'audit key',
            expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
            rights: AccessGroupRights.READ,
            allProjects: true,
        });
        expect(created.status).toBe(201);
        const { key } = (await created.json()) as CreatedPersonalApiKeyDto;

        const move = await getMove(admin, file.uuid, keyHeaders(key));
        expect(move).toBeDefined();
        expect(move).not.toHaveProperty('ipAddress');
        expect(move).not.toHaveProperty('userAgent');
    });

    test('if an event is logged outside a request, as in the worker, should leave the IP address and user agent null', async () => {
        const { owner, file } = await setupMovedFile();
        const audit = new FileAuditService(
            database.getRepository(FileEventEntity),
        );
        await audit.log(
            FileEventType.TOPICS_EXTRACTED,
            { fileUuid: file.uuid, actor: owner },
            true,
        );

        const event = await database
            .getRepository(FileEventEntity)
            .findOneByOrFail({
                file: { uuid: file.uuid },
                type: FileEventType.TOPICS_EXTRACTED,
            });
        expect(event.ipAddress).toBeNull();
        expect(event.userAgent).toBeNull();
    });

    test('should return a page of the newest events and the number of all of them', async () => {
        const { owner, file } = await setupMovedFile();
        const events = database.getRepository(FileEventEntity);
        await events.save(
            Array.from({ length: 5 }, (_, index) =>
                events.create({
                    type: FileEventType.TOPICS_EXTRACTED,
                    file: { uuid: file.uuid },
                    filenameSnapshot: file.filename,
                    details: {},
                    createdAt: new Date(Date.now() + (index + 1) * 1000),
                }),
            ),
        );
        const total = await events.countBy({ file: { uuid: file.uuid } });
        const page = async (skip: number): Promise<FileEventsDto> => {
            const response = await fetch(
                `${DEFAULT_URL}/files/${file.uuid}/events?take=3&skip=${String(skip)}`,
                { headers: getAuthHeaders(owner) },
            );
            expect(response.status).toBe(200);
            return (await response.json()) as FileEventsDto;
        };

        const first = await page(0);
        const second = await page(3);
        expect(first.count).toBe(total);
        expect(first.data).toHaveLength(3);
        const createdAt = [...first.data, ...second.data].map((event) =>
            new Date(event.createdAt).getTime(),
        );
        expect(
            createdAt.every(
                (time, index) =>
                    index === 0 || time <= (createdAt[index - 1] ?? 0),
            ),
        ).toBe(true);
        expect(
            new Set([...first.data, ...second.data].map(({ uuid }) => uuid))
                .size,
        ).toBe(first.data.length + second.data.length);
    });

    test('should log the start of an upload of a new file before it is confirmed', async () => {
        const { user, missionUuid } = await setupTestEnvironment(
            'file-events@kleinkram.dev',
            'File Events User',
        );
        const started = await send(user, 'POST', '/files/temporaryAccess', {
            filenames: ['unconfirmed.mcap'],
            missionUUID: missionUuid,
        });
        expect(started.status).toBe(201);

        const file = await database
            .getRepository(FileEntity)
            .findOneByOrFail({ filename: 'unconfirmed.mcap' });
        expect(file.state).toBe(FileState.UPLOADING);
        const events = await getEvents(user, file.uuid);
        expect(events).toHaveLength(1);
        expect(events[0]?.type).toBe(FileEventType.UPLOAD_STARTED);
        expect(events[0]?.actor?.uuid).toBe(user.uuid);
    });
});
