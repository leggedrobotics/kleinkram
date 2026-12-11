import type { FlatMissionDto, MissionReadmeDto } from '@kleinkram/api-dto';
import { MissionEntity, UserEntity } from '@kleinkram/backend-common';
import {
    buildFile,
    insertFile,
} from '@kleinkram/backend-common/entities/file/file-version.helpers';
import { AccessGroupRights, FileState, FileType } from '@kleinkram/shared';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../auth/utilities';
import { createMissionUsingPost, getAuthHeaders } from '../utils/api-calls';
import { database } from '../utils/database-utilities';
import {
    setupDatabaseHooks,
    setupTestEnvironment,
} from '../utils/test-helpers';

const setup = (): Promise<{
    user: UserEntity;
    projectUuid: string;
    missionUuid: string;
}> =>
    setupTestEnvironment(
        'mission-readme-file@kleinkram.dev',
        'Mission Readme File User',
    );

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

const mark = async (
    user: UserEntity,
    missionUuid: string,
    fileUuid: string | null,
): Promise<number> => {
    const response = await request(
        user,
        'PUT',
        `missions/${missionUuid}/readme-file`,
        { fileUuid },
    );
    return response.status;
};

const markedFile = async (
    user: UserEntity,
    missionUuid: string,
): Promise<string | null> => {
    const response = await request(user, 'GET', `missions/${missionUuid}`);
    expect(response.status).toBe(200);
    return ((await response.json()) as FlatMissionDto).readmeFileUuid;
};

const addFile = async (
    user: UserEntity,
    missionUuid: string,
    filename: string,
    type: FileType,
    state: FileState = FileState.OK,
): Promise<string> => {
    const mission = await database
        .getRepository(MissionEntity)
        .findOneByOrFail({ uuid: missionUuid });
    const file = await insertFile(
        database.manager,
        buildFile({
            filename,
            mission,
            creator: user,
            type,
            size: 1,
            date: new Date(),
            state,
        }),
    );
    return file.uuid;
};

describe('Mission README file', () => {
    setupDatabaseHooks();

    test('should be shown on the mission once marked', async () => {
        const { user, missionUuid } = await setup();
        const pdf = await addFile(
            user,
            missionUuid,
            'report.pdf',
            FileType.PDF,
        );

        expect(await markedFile(user, missionUuid)).toBeNull();
        expect(await mark(user, missionUuid, pdf)).toBe(204);
        expect(await markedFile(user, missionUuid)).toBe(pdf);

        expect(await mark(user, missionUuid, null)).toBe(204);
        expect(await markedFile(user, missionUuid)).toBeNull();
    });

    test('should take edits of the README if it is a Markdown file', async () => {
        const { user, missionUuid } = await setup();
        await addFile(user, missionUuid, 'README.md', FileType.MD);
        const notes = await addFile(user, missionUuid, 'notes.md', FileType.MD);
        expect(await mark(user, missionUuid, notes)).toBe(204);

        const response = await request(
            user,
            'PUT',
            `missions/${missionUuid}/readme`,
            { content: '# Notes' },
        );

        expect(response.status).toBe(200);
        const saved = (await response.json()) as MissionReadmeDto;
        expect(saved.fileUuid).toBe(notes);
        expect(saved.filename).toBe('notes.md');
    });

    test('if the README is a PDF, should refuse to save text into it', async () => {
        const { user, missionUuid } = await setup();
        const pdf = await addFile(
            user,
            missionUuid,
            'report.pdf',
            FileType.PDF,
        );
        expect(await mark(user, missionUuid, pdf)).toBe(204);

        const response = await request(
            user,
            'PUT',
            `missions/${missionUuid}/readme`,
            { content: '# Text' },
        );

        expect(response.status).toBe(409);
    });

    test('if the marked file is not readable yet, should save into README.md as the page shows it', async () => {
        const { user, missionUuid } = await setup();
        const readme = await addFile(
            user,
            missionUuid,
            'README.md',
            FileType.MD,
        );
        const uploading = await addFile(
            user,
            missionUuid,
            'report.pdf',
            FileType.PDF,
            FileState.UPLOADING,
        );
        expect(await mark(user, missionUuid, uploading)).toBe(204);

        const response = await request(
            user,
            'PUT',
            `missions/${missionUuid}/readme`,
            { content: '# Run notes' },
        );

        expect(response.status).toBe(200);
        expect(((await response.json()) as MissionReadmeDto).fileUuid).toBe(
            readme,
        );
    });

    test('should accept Markdown files and PDFs only', async () => {
        const { user, missionUuid } = await setup();
        const image = await addFile(
            user,
            missionUuid,
            'plot.png',
            FileType.PNG,
        );

        expect(await mark(user, missionUuid, image)).toBe(400);
        expect(await mark(user, missionUuid, 'not-a-uuid')).toBe(400);
        expect(await markedFile(user, missionUuid)).toBeNull();
    });

    test('should refuse a file of another mission', async () => {
        const { user, projectUuid, missionUuid } = await setup();
        const other = await createMissionUsingPost(
            {
                name: 'other_mission',
                projectUUID: projectUuid,
                metadata: {},
                ignoreMissingMetadata: true,
            },
            user,
        );
        const pdf = await addFile(user, other, 'report.pdf', FileType.PDF);

        expect(await mark(user, missionUuid, pdf)).toBe(404);
    });

    test('should be removed when the file is deleted', async () => {
        const { user, missionUuid } = await setup();
        const pdf = await addFile(
            user,
            missionUuid,
            'report.pdf',
            FileType.PDF,
        );
        expect(await mark(user, missionUuid, pdf)).toBe(204);

        const response = await request(user, 'DELETE', `files/${pdf}`);

        expect(response.status).toBe(200);
        expect(await markedFile(user, missionUuid)).toBeNull();
    });

    test('should be removed when the file moves to another mission', async () => {
        const { user, projectUuid, missionUuid } = await setup();
        const other = await createMissionUsingPost(
            {
                name: 'other_mission',
                projectUUID: projectUuid,
                metadata: {},
                ignoreMissingMetadata: true,
            },
            user,
        );
        const pdf = await addFile(
            user,
            missionUuid,
            'report.pdf',
            FileType.PDF,
        );
        expect(await mark(user, missionUuid, pdf)).toBe(204);

        const response = await request(user, 'PATCH', 'files', {
            fileUUIDs: [pdf],
            missionUUID: other,
        });

        expect(response.status).toBe(200);
        expect(await markedFile(user, missionUuid)).toBeNull();
        expect(await markedFile(user, other)).toBeNull();
    });

    test('should need write access', async () => {
        const { user: owner, projectUuid, missionUuid } = await setup();
        const pdf = await addFile(
            owner,
            missionUuid,
            'report.pdf',
            FileType.PDF,
        );
        const { user: other } = await generateAndFetchDatabaseUser(
            'external',
            'user',
        );
        const grant = async (rights: AccessGroupRights): Promise<void> => {
            const response = await request(
                owner,
                'POST',
                `projects/${projectUuid}/users`,
                { userUuid: other.uuid, rights },
            );
            expect(response.status).toBeLessThan(300);
        };

        expect(await mark(other, missionUuid, pdf)).toBe(403);
        await grant(AccessGroupRights.CREATE);
        expect(await mark(other, missionUuid, pdf)).toBe(403);
        await grant(AccessGroupRights.WRITE);
        expect(await mark(other, missionUuid, pdf)).toBe(204);
    });
});
