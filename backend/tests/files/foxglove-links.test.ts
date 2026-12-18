import {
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
    FileType,
    MAX_FOXGLOVE_LINK_BATCH_SIZE,
} from '@kleinkram/shared';
import { randomUUID } from 'node:crypto';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../auth/utilities';
import {
    createMissionUsingPost,
    createProjectUsingPost,
    getAuthHeaders,
} from '../utils/api-calls';
import { database } from '../utils/database-utilities';
import { setupDatabaseHooks } from '../utils/test-helpers';

/** A mission in a new project, readable by `reader` if given. */
async function createMission(
    owner: UserEntity,
    label: string,
    reader?: UserEntity,
): Promise<string> {
    const projectUuid = await createProjectUsingPost(
        {
            name: `foxglove_links_${label}_${String(Date.now())}`,
            description: 'Foxglove links test project',
            requiredMetadataTypes: [],
            accessGroups: reader
                ? [{ userUuid: reader.uuid, rights: AccessGroupRights.READ }]
                : [],
        },
        owner,
    );
    return createMissionUsingPost(
        {
            name: `foxglove_links_${label}`,
            projectUUID: projectUuid,
            metadata: {},
            ignoreMissingMetadata: true,
        },
        owner,
    );
}

async function createFile(
    owner: UserEntity,
    missionUuid: string,
    filename: string,
    type = FileType.MCAP,
): Promise<FileEntity> {
    return insertFile(
        database.getRepository(FileEntity).manager,
        buildFile({
            filename,
            mission: { uuid: missionUuid },
            creator: { uuid: owner.uuid },
            date: new Date(),
            type,
            size: 1024,
        }),
    );
}

async function requestLinks(
    user: UserEntity,
    fileUuids: string[],
): Promise<Response> {
    return fetch(`${DEFAULT_URL}/files/foxglove-links`, {
        method: 'POST',
        headers: {
            ...getAuthHeaders(user),
            // eslint-disable-next-line @typescript-eslint/naming-convention
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({ fileUuids }),
    });
}

const foxgloveEvents = (): Promise<FileEventEntity[]> =>
    database.getRepository(FileEventEntity).find({
        where: { type: FileEventType.FOXGLOVE_URL_GENERATED },
        relations: { file: true, actor: true, mission: true },
    });

const setupUsers = async (): Promise<{
    owner: UserEntity;
    reader: UserEntity;
}> => {
    const { user: owner } = await generateAndFetchDatabaseUser(
        'internal',
        'admin',
    );
    // external: not readable through the default group of internal users
    const { user: reader } = await generateAndFetchDatabaseUser(
        'external',
        'user',
    );
    return { owner, reader };
};

describe('Foxglove links for several files', () => {
    setupDatabaseHooks();

    test('should return one link per file in the order of the request', async () => {
        const { owner, reader } = await setupUsers();
        const missionUuid = await createMission(owner, 'order', reader);
        const files = await Promise.all(
            ['b.mcap', 'a.mcap', 'c.mcap'].map((name) =>
                createFile(owner, missionUuid, name),
            ),
        );
        const uuids = files.map((file) => file.uuid);

        const response = await requestLinks(reader, uuids);

        expect(response.status).toBe(200);
        const { links } = (await response.json()) as {
            links: { fileUuid: string; url: string }[];
        };
        expect(links.map((link) => link.fileUuid)).toEqual(uuids);
        for (const [index, link] of links.entries()) {
            expect(link.url).toContain(
                `/integrations/foxglove/${uuids[index] ?? ''}/`,
            );
        }
    });

    test.each([
        ['Foxglove', 'https://embed.foxglove.dev'],
        [
            'Lichtblick',
            // the API reads the same .env as the tests
            new URL(process.env.LICHTBLICK_URL ?? 'http://localhost:8005')
                .origin,
        ],
    ])('should let %s follow a link from its own origin', async (_, origin) => {
        const { owner, reader } = await setupUsers();
        const missionUuid = await createMission(owner, 'cors', reader);
        const file = await createFile(owner, missionUuid, 'cors.mcap');
        const linksResponse = await requestLinks(reader, [file.uuid]);
        const { links } = (await linksResponse.json()) as {
            links: { url: string }[];
        };

        const response = await fetch(links[0]?.url ?? '', {
            headers: { Origin: origin },
            redirect: 'manual',
        });

        expect(response.status).toBe(302);
        expect(response.headers.get('access-control-allow-origin')).toBe(
            origin,
        );
    });

    test('should record one audit event per file for the requesting user', async () => {
        const { owner, reader } = await setupUsers();
        const missionUuid = await createMission(owner, 'audit', reader);
        const files = await Promise.all(
            ['one.mcap', 'two.mcap'].map((name) =>
                createFile(owner, missionUuid, name),
            ),
        );

        await requestLinks(
            reader,
            files.map((file) => file.uuid),
        );

        const events = await foxgloveEvents();
        expect(events).toHaveLength(files.length);
        expect(new Set(events.map((event) => event.file?.uuid))).toEqual(
            new Set(files.map((file) => file.uuid)),
        );
        for (const event of events) {
            expect(event.actor?.uuid).toBe(reader.uuid);
            expect(event.mission?.uuid).toBe(missionUuid);
        }
    });

    test('if one file is in a project the user cannot read, should answer 403 and record nothing', async () => {
        const { owner, reader } = await setupUsers();
        const readable = await createFile(
            owner,
            await createMission(owner, 'readable', reader),
            'readable.mcap',
        );
        const hidden = await createFile(
            owner,
            await createMission(owner, 'hidden'),
            'hidden.mcap',
        );

        const response = await requestLinks(reader, [
            readable.uuid,
            hidden.uuid,
        ]);

        expect(response.status).toBe(403);
        expect(await foxgloveEvents()).toHaveLength(0);
    });

    test('if one file is not an MCAP or bag file, should answer 400 and record nothing', async () => {
        const { owner, reader } = await setupUsers();
        const missionUuid = await createMission(owner, 'type', reader);
        const recording = await createFile(owner, missionUuid, 'run.mcap');
        const other = await createFile(
            owner,
            missionUuid,
            'notes.yaml',
            FileType.YAML,
        );

        const response = await requestLinks(reader, [
            recording.uuid,
            other.uuid,
        ]);

        expect(response.status).toBe(400);
        expect(await foxgloveEvents()).toHaveLength(0);
    });

    test('if the request lists more files than the limit, should answer 400', async () => {
        const { reader } = await setupUsers();
        const fileUuids = Array.from(
            { length: MAX_FOXGLOVE_LINK_BATCH_SIZE + 1 },
            () => randomUUID(),
        );

        const response = await requestLinks(reader, fileUuids);

        expect(response.status).toBe(400);
    });
});

/** A link for one file, pointed at the API under test. */
const linkFor = async (): Promise<URL> => {
    const { owner, reader } = await setupUsers();
    const missionUuid = await createMission(owner, 'redirect', reader);
    const file = await createFile(owner, missionUuid, 'run.mcap');
    const response = await requestLinks(reader, [file.uuid]);
    const { links } = (await response.json()) as {
        links: { url: string }[];
    };
    const link = new URL(links[0]?.url ?? '');
    return new URL(`${link.pathname}${link.search}`, DEFAULT_URL);
};

const openLink = (link: URL): Promise<Response> =>
    fetch(link, { headers: getAuthHeaders(), redirect: 'manual' });

describe('Foxglove link redirect', () => {
    setupDatabaseHooks();

    test('should redirect a valid link to the file', async () => {
        const link = await linkFor();

        const response = await openLink(link);

        expect(response.status).toBe(302);
    });

    test('if the signature of a link was changed, should answer 400', async () => {
        const link = await linkFor();
        const signature = link.searchParams.get('signature') ?? '';
        const tampered = `${signature.startsWith('0') ? '1' : '0'}${signature.slice(1)}`;
        link.searchParams.set('signature', tampered);

        const response = await openLink(link);

        expect(response.status).toBe(400);
    });
});
