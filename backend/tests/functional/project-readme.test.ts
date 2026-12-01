import type { ProjectReadmeDto } from '@kleinkram/api-dto';
import { MissionEntity, UserEntity } from '@kleinkram/backend-common';
import {
    AccessGroupRights,
    PROJECT_README_MAX_LENGTH,
} from '@kleinkram/shared';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../auth/utilities';
import { getAuthHeaders } from '../utils/api-calls';
import { database } from '../utils/database-utilities';
import {
    setupDatabaseHooks,
    setupTestEnvironment,
} from '../utils/test-helpers';

const request = (
    user: UserEntity,
    method: string,
    path: string,
    body?: unknown,
): Promise<Response> =>
    fetch(`${DEFAULT_URL}/projects/${path}`, {
        method,
        headers: {
            ...getAuthHeaders(user),
            // eslint-disable-next-line @typescript-eslint/naming-convention
            'Content-Type': 'application/json',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

const setup = async (): Promise<{ user: UserEntity; projectUuid: string }> => {
    const { user, missionUuid } = await setupTestEnvironment(
        'project-readme@kleinkram.dev',
        'Project Readme User',
    );
    const mission = await database.getRepository(MissionEntity).findOneOrFail({
        where: { uuid: missionUuid },
        relations: { project: true },
    });
    return { user, projectUuid: mission.project?.uuid ?? '' };
};

const save = async (
    user: UserEntity,
    projectUuid: string,
    body: unknown,
): Promise<number> => {
    const response = await request(user, 'PUT', `${projectUuid}/readme`, body);
    return response.status;
};

const load = async (
    user: UserEntity,
    projectUuid: string,
): Promise<ProjectReadmeDto> => {
    const response = await request(user, 'GET', `${projectUuid}/readme`);
    expect(response.status).toBe(200);
    return (await response.json()) as ProjectReadmeDto;
};

describe('Project README', () => {
    setupDatabaseHooks();

    test('should be empty for a project without one', async () => {
        const { user, projectUuid } = await setup();
        expect(await load(user, projectUuid)).toMatchObject({
            content: null,
            version: 0,
            updatedAt: null,
            updatedBy: null,
        });
    });

    test('should be saved, replaced and deleted', async () => {
        const { user, projectUuid } = await setup();

        expect(await save(user, projectUuid, { content: '# One' })).toBe(200);
        expect(await load(user, projectUuid)).toMatchObject({
            content: '# One',
            version: 1,
            updatedBy: { uuid: user.uuid },
        });

        // without a base version the newest one is replaced
        expect(await save(user, projectUuid, { content: '# Two' })).toBe(200);
        expect(await load(user, projectUuid)).toMatchObject({
            content: '# Two',
            version: 2,
        });

        const deleted = await request(user, 'DELETE', `${projectUuid}/readme`);
        expect(deleted.status).toBe(200);
        expect(await load(user, projectUuid)).toMatchObject({
            content: null,
            version: 0,
        });

        // and it can be added again
        expect(
            await save(user, projectUuid, { content: '# 3', baseVersion: 0 }),
        ).toBe(200);
    });

    test('should accept only one of several changes to the same version', async () => {
        const { user, projectUuid } = await setup();
        await save(user, projectUuid, { content: '# 1' });
        for (let baseVersion = 1; baseVersion <= 10; baseVersion++) {
            const statuses = await Promise.all(
                ['a', 'b', 'c', 'd', 'e'].map((content) =>
                    save(user, projectUuid, { content, baseVersion }),
                ),
            );
            statuses.sort();
            expect(statuses).toEqual([200, 409, 409, 409, 409]);
        }
        expect(await load(user, projectUuid)).toMatchObject({ version: 11 });
    });

    test('should reject a change based on a README that was deleted and replaced', async () => {
        const { user, projectUuid } = await setup();
        await save(user, projectUuid, { content: '# Old' });
        await request(user, 'DELETE', `${projectUuid}/readme`);
        await save(user, projectUuid, { content: '# New', baseVersion: 0 });

        expect(
            await save(user, projectUuid, { content: 'late', baseVersion: 1 }),
        ).toBe(409);
        expect(await load(user, projectUuid)).toMatchObject({
            content: '# New',
            version: 2,
        });
    });

    test('should reject a change based on an outdated version', async () => {
        const { user, projectUuid } = await setup();
        await save(user, projectUuid, { content: '# One', baseVersion: 0 });

        expect(
            await save(user, projectUuid, { content: 'late', baseVersion: 0 }),
        ).toBe(409);
        expect(
            await save(user, projectUuid, { content: 'ok', baseVersion: 1 }),
        ).toBe(200);
        expect(await load(user, projectUuid)).toMatchObject({ content: 'ok' });
    });

    test('should let one of two simultaneous changes win', async () => {
        const { user, projectUuid } = await setup();
        await save(user, projectUuid, { content: '# One' });

        const statuses = await Promise.all(
            ['a', 'b'].map((content) =>
                save(user, projectUuid, { content, baseVersion: 1 }),
            ),
        );
        // eslint-disable-next-line unicorn/no-array-sort
        expect([...statuses].sort((a, b) => a - b)).toEqual([200, 409]);

        // without a base version both are saved, one after the other
        const overwrites = await Promise.all(
            ['c', 'd'].map((content) => save(user, projectUuid, { content })),
        );
        expect(overwrites).toEqual([200, 200]);
        expect(await load(user, projectUuid)).toMatchObject({ version: 4 });
    });

    test('should reject invalid content', async () => {
        const { user, projectUuid } = await setup();
        for (const content of [
            '',
            'a\0b',
            null,
            'x'.repeat(PROJECT_README_MAX_LENGTH + 1),
        ]) {
            expect(await save(user, projectUuid, { content })).toBe(400);
        }
        expect(
            await save(user, projectUuid, {
                content: 'x'.repeat(PROJECT_README_MAX_LENGTH),
            }),
        ).toBe(200);
    });

    test('should need read access to see it and write access to change it', async () => {
        const { user: owner, projectUuid } = await setup();
        await save(owner, projectUuid, { content: '# One' });
        const { user: other } = await generateAndFetchDatabaseUser(
            'external',
            'user',
        );

        const read = (): Promise<Response> =>
            request(other, 'GET', `${projectUuid}/readme`);
        const unauthorized = await read();
        expect(unauthorized.status).toBe(403);

        const grant = async (rights: AccessGroupRights): Promise<void> => {
            const response = await request(
                owner,
                'POST',
                `${projectUuid}/users`,
                { userUuid: other.uuid, rights },
            );
            expect(response.status).toBeLessThan(300);
        };

        await grant(AccessGroupRights.CREATE);
        expect(await load(other, projectUuid)).toMatchObject({
            content: '# One',
        });
        expect(await save(other, projectUuid, { content: 'no' })).toBe(403);
        const deleted = await request(other, 'DELETE', `${projectUuid}/readme`);
        expect(deleted.status).toBe(403);

        await grant(AccessGroupRights.WRITE);
        expect(await save(other, projectUuid, { content: 'yes' })).toBe(200);
    });
});
