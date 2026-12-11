import type {
    DownloadLinkDto,
    FileEventDto,
    FileEventsDto,
} from '@kleinkram/api-dto';
import {
    DownloadLinkEntity,
    FileEntity,
    FileEventEntity,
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
    UserRole,
} from '@kleinkram/shared';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../auth/utilities';
import { getAuthHeaders } from '../utils/api-calls';
import { database } from '../utils/database-utilities';
import {
    setupDatabaseHooks,
    setupTestEnvironment,
} from '../utils/test-helpers';

const BROWSER = 'Mozilla/5.0 (X11; Linux x86_64) Firefox/133.0';
const CURL = 'curl/8.5.0';

const send = (
    user: UserEntity,
    method: string,
    path: string,
    body?: unknown,
): Promise<Response> =>
    fetch(`${DEFAULT_URL}${path}`, {
        method,
        headers: {
            ...getAuthHeaders(user),
            // eslint-disable-next-line @typescript-eslint/naming-convention
            'Content-Type': 'application/json',
        },
        body: JSON.stringify(body ?? {}),
    });

/** Opens a link the way someone without an account would. */
const open = (url: string, userAgent = BROWSER): Promise<Response> =>
    fetch(url, {
        redirect: 'manual',
        // eslint-disable-next-line @typescript-eslint/naming-convention
        headers: { 'User-Agent': userAgent },
    });

const createLink = async (
    user: UserEntity,
    fileUuid: string,
    body: unknown = {},
): Promise<DownloadLinkDto> => {
    const response = await send(
        user,
        'POST',
        `/files/${fileUuid}/download-links`,
        body,
    );
    expect(response.status).toBe(201);
    return (await response.json()) as DownloadLinkDto;
};

const eventsOf = async (
    user: UserEntity,
    fileUuid: string,
    type: FileEventType,
): Promise<FileEventDto[]> => {
    const response = await fetch(`${DEFAULT_URL}/files/${fileUuid}/events`, {
        headers: getAuthHeaders(user),
    });
    expect(response.status).toBe(200);
    const { data } = (await response.json()) as FileEventsDto;
    return data.filter((event) => event.type === type);
};

const addFile = (
    user: UserEntity,
    missionUuid: string,
    filename: string,
): Promise<FileEntity> =>
    insertFile(
        database.manager,
        buildFile({
            filename,
            mission: { uuid: missionUuid },
            creator: { uuid: user.uuid },
            date: new Date(),
            type: FileType.MCAP,
            size: 1,
            state: FileState.OK,
        }),
    );

const firstEventOf = async (
    user: UserEntity,
    fileUuid: string,
    type: FileEventType,
): Promise<FileEventDto | undefined> => {
    const events = await eventsOf(user, fileUuid, type);
    return events.at(0);
};

const setupFile = async (
    role = UserRole.ADMIN,
): Promise<{
    user: UserEntity;
    file: FileEntity;
    projectUuid: string;
    missionUuid: string;
}> => {
    const { user, missionUuid, projectUuid } = await setupTestEnvironment(
        'download-links@leggedrobotics.com',
        'Download Links User',
        role,
    );
    const file = await addFile(user, missionUuid, 'run 1.mcap');
    return { user, file, projectUuid, missionUuid };
};

describe('Download links', () => {
    setupDatabaseHooks();

    test('should create a link that redirects to the file in the storage', async () => {
        const { user, file } = await setupFile();
        const link = await createLink(user, file.uuid);

        expect(link.url).toMatch(/\/download\/[^/]+\/run%201\.mcap$/);
        expect(new Date(link.expiresAt).getTime()).toBeGreaterThan(
            Date.now() + 6 * 24 * 60 * 60 * 1000,
        );

        const response = await open(link.url);
        expect(response.status).toBe(302);
        expect(response.headers.get('location')).toContain(file.uuid);
        expect(response.headers.get('cache-control')).toBe('no-store');
    });

    test('should log the creation of a link with its creator', async () => {
        const { user, file } = await setupFile();
        const link = await createLink(user, file.uuid);

        const created = await firstEventOf(
            user,
            file.uuid,
            FileEventType.DOWNLOAD_LINK_CREATED,
        );
        expect(created?.actor?.uuid).toBe(user.uuid);
        expect(created?.details).toMatchObject({
            linkId: link.uuid,
            versionNumber: 1,
            expiresIn: '7 days',
        });
    });

    test('should log each use of a link with the address and client but no actor', async () => {
        const { user, file } = await setupFile();
        const link = await createLink(user, file.uuid);
        await open(link.url, CURL);

        const used = await firstEventOf(
            user,
            file.uuid,
            FileEventType.DOWNLOAD_LINK_USED,
        );
        expect(used?.actor).toBeUndefined();
        expect(used?.userAgent).toBe(CURL);
        expect(used?.ipAddress).toEqual(expect.any(String));
        expect(used?.details).toMatchObject({
            linkId: link.uuid,
            linkCreatedBy: user.uuid,
        });
    });

    test('if the same client uses a link again within five minutes, should log one use', async () => {
        const { user, file } = await setupFile();
        const link = await createLink(user, file.uuid);
        await open(link.url);
        await open(link.url);
        await open(link.url, CURL);

        const uses = await eventsOf(
            user,
            file.uuid,
            FileEventType.DOWNLOAD_LINK_USED,
        );
        expect(uses).toHaveLength(2);
        expect(uses.map((use) => use.userAgent)).toEqual(
            expect.arrayContaining([BROWSER, CURL]),
        );
    });

    test('if the same client opens a link several times at once, should log one use', async () => {
        const { user, file } = await setupFile();
        const link = await createLink(user, file.uuid);
        await Promise.all(Array.from({ length: 5 }, () => open(link.url)));

        const uses = await eventsOf(
            user,
            file.uuid,
            FileEventType.DOWNLOAD_LINK_USED,
        );
        expect(uses).toHaveLength(1);
    });

    test('if a link has expired, should refuse it and log no use', async () => {
        const { user, file } = await setupFile();
        const link = await createLink(user, file.uuid);
        await database
            .getRepository(DownloadLinkEntity)
            .update(link.uuid, { expiresAt: new Date(Date.now() - 1000) });

        const response = await open(link.url);
        expect(response.status).toBe(410);
        expect(
            await eventsOf(user, file.uuid, FileEventType.DOWNLOAD_LINK_USED),
        ).toHaveLength(0);
    });

    test('if the file of a link is deleted, should refuse the link', async () => {
        const { user, file } = await setupFile();
        const link = await createLink(user, file.uuid);
        await database.getRepository(FileEntity).softDelete(file.uuid);

        const response = await open(link.url);
        expect(response.status).toBe(410);
    });

    test('if the signature of a link is changed, should not find the link', async () => {
        const { user, file } = await setupFile();
        const link = await createLink(user, file.uuid);
        const forged = link.url.replace(/\.[\w-]+\//, '.AAAA/');

        const response = await open(forged);
        expect(response.status).toBe(404);
        expect(
            await database
                .getRepository(FileEventEntity)
                .countBy({ type: FileEventType.DOWNLOAD_LINK_USED }),
        ).toBe(0);
    });

    test('if the version does not belong to the file, should create no link', async () => {
        const { user, file, missionUuid } = await setupFile();
        const other = await addFile(user, missionUuid, 'run 2.mcap');

        const response = await send(
            user,
            'POST',
            `/files/${file.uuid}/download-links`,
            { versionUuid: other.uuid },
        );
        expect(response.status).toBe(404);
    });

    test('if the user cannot read the file, should create no link', async () => {
        const { file } = await setupFile();
        const { user: stranger } = await generateAndFetchDatabaseUser(
            'external',
            'user',
        );

        const response = await send(
            stranger,
            'POST',
            `/files/${file.uuid}/download-links`,
        );
        expect(response.status).toBe(403);
    });

    test('should show the creator of a link who used it, and hide it from other readers', async () => {
        const {
            user: creator,
            file,
            projectUuid,
        } = await setupFile(UserRole.USER);
        const link = await createLink(creator, file.uuid);
        await open(link.url, CURL);

        const { user: reader } = await generateAndFetchDatabaseUser(
            'external',
            'user',
        );
        const granted = await send(
            creator,
            'POST',
            `/projects/${projectUuid}/users`,
            { userUuid: reader.uuid, rights: AccessGroupRights.READ },
        );
        expect(granted.status).toBeLessThan(300);

        const seenByCreator = await firstEventOf(
            creator,
            file.uuid,
            FileEventType.DOWNLOAD_LINK_USED,
        );
        expect(seenByCreator?.userAgent).toBe(CURL);

        const seenByReader = await firstEventOf(
            reader,
            file.uuid,
            FileEventType.DOWNLOAD_LINK_USED,
        );
        expect(seenByReader).toBeDefined();
        expect(seenByReader).not.toHaveProperty('userAgent');
        expect(seenByReader).not.toHaveProperty('ipAddress');
    });
});
