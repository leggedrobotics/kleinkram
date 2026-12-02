import type { FileEventsDto, MissionReadmeDto } from '@kleinkram/api-dto';
import {
    FileEntity,
    FileVersionEntity,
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
import { createHash } from 'node:crypto';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../auth/utilities';
import { getAuthHeaders } from '../utils/api-calls';
import { database } from '../utils/database-utilities';
import {
    setupDatabaseHooks,
    setupTestEnvironment,
} from '../utils/test-helpers';

const setup = (): Promise<{ user: UserEntity; missionUuid: string }> =>
    setupTestEnvironment('mission-readme@kleinkram.dev', 'Mission Readme User');

const request = (
    user: UserEntity,
    method: string,
    path: string,
    body?: unknown,
): Promise<Response> =>
    fetch(`${DEFAULT_URL}/${path}`, {
        method,
        headers: {
            ...getAuthHeaders(user),
            // eslint-disable-next-line @typescript-eslint/naming-convention
            'Content-Type': 'application/json',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

const saveStatus = async (
    user: UserEntity,
    missionUuid: string,
    body: unknown,
): Promise<number> => {
    const response = await request(
        user,
        'PUT',
        `missions/${missionUuid}/readme`,
        body,
    );
    return response.status;
};

const save = async (
    user: UserEntity,
    missionUuid: string,
    body: unknown,
): Promise<MissionReadmeDto> => {
    const response = await request(
        user,
        'PUT',
        `missions/${missionUuid}/readme`,
        body,
    );
    expect(response.status).toBe(200);
    return (await response.json()) as MissionReadmeDto;
};

/** What a download of the file returns. */
const download = async (
    user: UserEntity,
    fileUuid: string,
): Promise<string> => {
    const response = await request(
        user,
        'GET',
        `files/${fileUuid}/download?expires=true&preview_only=true`,
    );
    expect(response.status).toBe(200);
    const { url } = (await response.json()) as { url: string };
    const stored = await fetch(url);
    return stored.text();
};

const readmeFiles = (missionUuid: string): Promise<FileEntity[]> =>
    database.getRepository(FileEntity).find({
        where: { mission: { uuid: missionUuid } },
        relations: { versions: true },
    });

describe('Mission README', () => {
    setupDatabaseHooks();

    test('should be added as a file', async () => {
        const { user, missionUuid } = await setup();

        const saved = await save(user, missionUuid, {
            content: '# Grüezi',
            baseVersionUuid: null,
        });

        expect(saved.filename).toBe('README.md');
        expect(saved.versionUuid).toBe(saved.fileUuid);
        const [file] = await readmeFiles(missionUuid);
        expect(file.uuid).toBe(saved.fileUuid);
        expect(file.type).toBe(FileType.MD);
        expect(file.state).toBe(FileState.OK);
        expect(file.size).toBe(Buffer.byteLength('# Grüezi'));
        expect(file.hash).toBe(
            createHash('md5').update('# Grüezi').digest('base64'),
        );
        expect(await download(user, saved.fileUuid)).toBe('# Grüezi');
    });

    test('should become a new version of the file when changed', async () => {
        const { user, missionUuid } = await setup();
        const first = await save(user, missionUuid, { content: '# One' });

        const second = await save(user, missionUuid, {
            content: '# Two',
            baseVersionUuid: first.versionUuid,
        });

        expect(second.fileUuid).toBe(first.fileUuid);
        expect(second.versionUuid).not.toBe(first.versionUuid);
        const files = await readmeFiles(missionUuid);
        expect(files).toHaveLength(1);
        expect(files[0]?.versions).toHaveLength(2);
        expect(await download(user, first.fileUuid)).toBe('# Two');

        const response = await request(
            user,
            'GET',
            `files/${first.fileUuid}/events`,
        );
        const events = (await response.json()) as FileEventsDto;
        expect(
            events.data.filter(
                (event) => event.type === FileEventType.VERSION_UPLOADED,
            ),
        ).toHaveLength(1);
    });

    test('should reject a change based on an outdated version', async () => {
        const { user, missionUuid } = await setup();
        const first = await save(user, missionUuid, {
            content: '# One',
            baseVersionUuid: null,
        });
        // someone who saw no README yet
        expect(
            await saveStatus(user, missionUuid, {
                content: 'late',
                baseVersionUuid: null,
            }),
        ).toBe(409);

        const statuses = await Promise.all(
            ['a', 'b'].map((content) =>
                saveStatus(user, missionUuid, {
                    content,
                    baseVersionUuid: first.versionUuid,
                }),
            ),
        );
        // eslint-disable-next-line unicorn/no-array-sort
        expect([...statuses].sort((a, b) => a - b)).toEqual([200, 409]);

        // what was rejected leaves nothing behind
        expect(
            await database
                .getRepository(FileVersionEntity)
                .countBy({ fileUuid: first.fileUuid }),
        ).toBe(2);
    });

    test('should save the readable README if another casing failed', async () => {
        const { user, missionUuid } = await setup();
        const mission = await database
            .getRepository(MissionEntity)
            .findOneByOrFail({ uuid: missionUuid });
        const addReadme = (filename: string, state: FileState) =>
            insertFile(
                database.manager,
                buildFile({
                    filename,
                    mission,
                    creator: user,
                    type: FileType.MD,
                    size: 1,
                    date: new Date(),
                    state,
                }),
            );
        await addReadme('README.md', FileState.ERROR);
        // the README the page shows, as it lists OK files only
        const shown = await addReadme('readme.md', FileState.OK);

        const saved = await save(user, missionUuid, {
            content: '# Fixed',
            baseVersionUuid: shown.uuid,
        });

        expect(saved.fileUuid).toBe(shown.uuid);
    });

    test('should let one of two simultaneous first READMEs win', async () => {
        const { user, missionUuid } = await setup();
        const statuses = await Promise.all(
            ['a', 'b'].map((content) =>
                saveStatus(user, missionUuid, {
                    content,
                    baseVersionUuid: null,
                }),
            ),
        );
        // eslint-disable-next-line unicorn/no-array-sort
        expect([...statuses].sort((a, b) => a - b)).toEqual([200, 409]);
        expect(await readmeFiles(missionUuid)).toHaveLength(1);
    });

    test('should not compete with an upload of a new version', async () => {
        const { user, missionUuid } = await setup();
        await save(user, missionUuid, { content: '# One' });
        const upload = await request(user, 'POST', 'files/temporaryAccess', {
            filenames: ['README.md'],
            missionUUID: missionUuid,
            newVersion: true,
        });
        expect(upload.status).toBe(201);

        expect(await saveStatus(user, missionUuid, { content: '# Two' })).toBe(
            409,
        );
    });

    test('should reject invalid content', async () => {
        const { user, missionUuid } = await setup();
        for (const body of [
            { content: '' },
            { content: 'a\0b' },
            {},
            { content: 'ok', baseVersionUuid: 'not-a-uuid' },
        ]) {
            expect(await saveStatus(user, missionUuid, body)).toBe(400);
        }
        expect(await readmeFiles(missionUuid)).toHaveLength(0);
    });

    test('should need write access', async () => {
        const { user: owner, missionUuid } = await setup();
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
            const response = await request(
                owner,
                'POST',
                `projects/${mission.project?.uuid ?? ''}/users`,
                { userUuid: other.uuid, rights },
            );
            expect(response.status).toBeLessThan(300);
        };
        const content = '# One';

        expect(await saveStatus(other, missionUuid, { content })).toBe(403);
        await grant(AccessGroupRights.CREATE);
        expect(await saveStatus(other, missionUuid, { content })).toBe(403);
        await grant(AccessGroupRights.WRITE);
        expect(await saveStatus(other, missionUuid, { content })).toBe(200);
    });
});
