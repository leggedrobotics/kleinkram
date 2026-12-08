import type { FileEventDto, FileEventsDto } from '@kleinkram/api-dto';
import {
    FileEntity,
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
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../auth/utilities';
import {
    createMissionUsingPost,
    createProjectUsingPost,
    getAuthHeaders,
} from '../utils/api-calls';
import { database } from '../utils/database-utilities';
import {
    setupDatabaseHooks,
    setupTestEnvironment,
} from '../utils/test-helpers';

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
        },
        body: JSON.stringify(body),
    });

const getEvents = async (
    user: UserEntity,
    fileUuid: string,
): Promise<FileEventDto[]> => {
    const response = await fetch(`${DEFAULT_URL}/files/${fileUuid}/events`, {
        headers: getAuthHeaders(user),
    });
    expect(response.status).toBe(200);
    const { data } = (await response.json()) as FileEventsDto;
    return data;
};

const getMove = async (
    user: UserEntity,
    fileUuid: string,
): Promise<FileEventDto | undefined> => {
    const events = await getEvents(user, fileUuid);
    return events.find(({ type }) => type === FileEventType.MOVED);
};

/** A file moved from a mission in one project into one of another. */
const setupMovedFile = async (): Promise<{
    owner: UserEntity;
    reader: UserEntity;
    file: FileEntity;
    sourceUuid: string;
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
    return { owner, reader, file, sourceUuid };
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
