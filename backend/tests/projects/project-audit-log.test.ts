import { appVersion } from '@/app-version';
import {
    AccessGroupEntity,
    MissionEntity,
    ProjectEntity,
    ProjectEventEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import {
    AccessGroupRights,
    AuditArea,
    AuditCredentialKind,
    DataType,
    ProjectEventType,
    PUBLIC_ACCESS_GROUP,
} from '@kleinkram/shared';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../auth/utilities';
import {
    createMetadataTypeUsingPost,
    createMissionUsingPost,
    createProjectUsingPost,
    getAuthHeaders,
} from '../utils/api-calls';
import { database } from '../utils/database-utilities';
import { setupDatabaseHooks } from '../utils/test-helpers';

interface Entry {
    area: AuditArea;
    type: string;
    actor: { uuid: string; name: string } | null;
    target: {
        kind: string;
        uuid: string | null;
        name: string;
        project?: { uuid: string | null; name: string };
    };
    details: Record<string, unknown>;
    ipAddress: string | null;
    userAgent: string | null;
    credential: unknown;
}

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
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

const statusOf = async (
    user: UserEntity,
    method: string,
    path: string,
    body?: unknown,
): Promise<number> => {
    const response = await send(user, method, path, body);
    return response.status;
};

const readLog = async (user: UserEntity, path: string): Promise<Entry[]> => {
    const response = await send(user, 'GET', `${path}/audit-log`);
    expect(response.status).toBe(200);
    return ((await response.json()) as { data: Entry[] }).data;
};

const DAY_MS = 24 * 60 * 60 * 1000;

const ofType = (entries: Entry[], type: ProjectEventType): Entry[] =>
    entries.filter((entry) => (entry.type as ProjectEventType) === type);

describe('Project Audit Log', () => {
    setupDatabaseHooks();

    let owner: UserEntity;
    let projectUuid: string;

    beforeEach(async () => {
        ({ user: owner } = await generateAndFetchDatabaseUser(
            'internal',
            'user',
        ));
        projectUuid = await createProjectUsingPost(
            { name: 'audit_project', description: 'first' },
            owner,
        );
    });

    test('should record who created the project', async () => {
        const entries = await readLog(owner, `/projects/${projectUuid}`);

        expect(ofType(entries, ProjectEventType.PROJECT_CREATED)).toEqual([
            expect.objectContaining({
                area: AuditArea.PROJECT,
                actor: { uuid: owner.uuid, name: owner.name },
                target: expect.objectContaining({
                    kind: 'project',
                    uuid: projectUuid,
                    name: 'audit_project',
                }) as unknown,
                details: expect.objectContaining({
                    description: 'first',
                    visibility: 'restricted',
                }) as unknown,
            }),
        ]);
    });

    test('should record a rename and a change with the values before and after', async () => {
        const response = await send(owner, 'PUT', `/projects/${projectUuid}`, {
            name: 'audit_project_renamed',
            description: 'second',
            autoConvert: false,
        });
        expect(response.status).toBe(200);

        const entries = await readLog(owner, `/projects/${projectUuid}`);
        expect(
            ofType(entries, ProjectEventType.PROJECT_RENAMED)[0]?.details,
        ).toEqual({
            name: { before: 'audit_project', after: 'audit_project_renamed' },
        });
        // autoConvert did not change, so it is left out
        expect(
            ofType(entries, ProjectEventType.PROJECT_UPDATED)[0]?.details,
        ).toEqual({ description: { before: 'first', after: 'second' } });
    });

    test('if nothing changes, should record no update', async () => {
        await send(owner, 'PUT', `/projects/${projectUuid}`, {
            name: 'audit_project',
            description: 'first',
        });

        const entries = await readLog(owner, `/projects/${projectUuid}`);
        expect(ofType(entries, ProjectEventType.PROJECT_RENAMED)).toEqual([]);
        expect(ofType(entries, ProjectEventType.PROJECT_UPDATED)).toEqual([]);
    });

    test('should record when the project becomes public and restricted again', async () => {
        const grant = await send(
            owner,
            'POST',
            `/access-groups/${PUBLIC_ACCESS_GROUP.uuid}/projects`,
            {
                projects: [{ projectUuid, rights: AccessGroupRights.READ }],
            },
        );
        expect(grant.status).toBeLessThan(300);
        const revoke = await send(
            owner,
            'DELETE',
            `/access-groups/${PUBLIC_ACCESS_GROUP.uuid}/projects/${projectUuid}`,
        );
        expect(revoke.status).toBeLessThan(300);

        const entries = await readLog(owner, `/projects/${projectUuid}`);
        expect(
            ofType(entries, ProjectEventType.PROJECT_VISIBILITY_CHANGED).map(
                (entry) => entry.details.visibility,
            ),
        ).toEqual([
            { before: 'public', after: 'restricted' },
            { before: 'restricted', after: 'public' },
        ]);
    });

    test('should record the creation, rename, metadata change and deletion of a mission', async () => {
        const fieldUuid = await createMetadataTypeUsingPost(
            { name: 'weather', type: DataType.STRING },
            owner,
            projectUuid,
        );
        const missionUuid = await createMissionUsingPost(
            {
                name: 'audit_mission',
                projectUUID: projectUuid,
                metadata: { [fieldUuid]: 'sunny' },
            },
            owner,
        );
        expect(
            await statusOf(owner, 'PATCH', `/missions/${missionUuid}/name`, {
                name: 'audit_mission_renamed',
            }),
        ).toBe(200);
        expect(
            await statusOf(owner, 'POST', `/missions/${missionUuid}/metadata`, {
                metadata: { [fieldUuid]: 'rainy' },
            }),
        ).toBeLessThan(300);

        const missionLog = await readLog(owner, `/missions/${missionUuid}`);
        expect(missionLog.map((entry) => entry.type)).toEqual([
            ProjectEventType.MISSION_METADATA_CHANGED,
            ProjectEventType.MISSION_RENAMED,
            ProjectEventType.MISSION_CREATED,
        ]);
        expect(missionLog[0]?.details).toEqual({
            metadata: { weather: { before: 'sunny', after: 'rainy' } },
        });
        expect(missionLog[1]?.details).toEqual({
            name: { before: 'audit_mission', after: 'audit_mission_renamed' },
        });
        expect(missionLog[2]).toMatchObject({
            target: {
                kind: 'mission',
                uuid: missionUuid,
                name: 'audit_mission_renamed',
                project: { uuid: projectUuid, name: 'audit_project' },
            },
            details: { metadata: { weather: 'sunny' } },
        });

        expect(
            await statusOf(owner, 'DELETE', `/missions/${missionUuid}`),
        ).toBe(200);
        const projectLog = await readLog(owner, `/projects/${projectUuid}`);
        expect(projectLog[0]).toMatchObject({
            type: ProjectEventType.MISSION_DELETED,
            actor: { uuid: owner.uuid },
            // a deleted mission is named but not linked
            target: {
                kind: 'mission',
                uuid: null,
                name: 'audit_mission_renamed',
            },
        });
    });

    test('should record a move in the logs of both projects', async () => {
        const target = await createProjectUsingPost(
            { name: 'audit_target', description: 'target' },
            owner,
        );
        const missionUuid = await createMissionUsingPost(
            { name: 'moving_mission', projectUUID: projectUuid },
            owner,
        );

        const response = await send(
            owner,
            'POST',
            `/missions/${missionUuid}/move?projectUUID=${target}`,
        );
        expect(response.status).toBe(201);

        for (const uuid of [projectUuid, target]) {
            const moves = ofType(
                await readLog(owner, `/projects/${uuid}`),
                ProjectEventType.MISSION_MOVED,
            );
            expect(moves).toHaveLength(1);
            expect(moves[0]?.details).toEqual({
                project: { before: 'audit_project', after: 'audit_target' },
            });
        }
    });

    test('if a mission moved away and was renamed, should name it in the old project as it was then', async () => {
        const target = await createProjectUsingPost(
            { name: 'audit_hidden', description: 'target' },
            owner,
        );
        const missionUuid = await createMissionUsingPost(
            { name: 'old_name', projectUUID: projectUuid },
            owner,
        );
        expect(
            await statusOf(
                owner,
                'POST',
                `/missions/${missionUuid}/move?projectUUID=${target}`,
            ),
        ).toBe(201);
        expect(
            await statusOf(owner, 'PATCH', `/missions/${missionUuid}/name`, {
                name: 'new_name',
            }),
        ).toBe(200);
        expect(
            await statusOf(owner, 'PUT', `/projects/${target}`, {
                name: 'audit_hidden_renamed',
            }),
        ).toBe(200);

        const entries = await readLog(owner, `/projects/${projectUuid}`);
        const missionEntries = entries.filter(
            (entry) => entry.target.kind === 'mission',
        );

        expect(missionEntries.map((entry) => entry.type)).toEqual([
            ProjectEventType.MISSION_MOVED,
            ProjectEventType.MISSION_CREATED,
        ]);
        for (const entry of missionEntries) {
            expect(entry.target).toMatchObject({
                uuid: null,
                name: 'old_name',
            });
        }
        expect(missionEntries[0].target.project).toEqual({
            uuid: null,
            name: 'audit_hidden',
        });
        expect(JSON.stringify(entries)).not.toContain('new_name');
        expect(JSON.stringify(entries)).not.toContain('audit_hidden_renamed');
    });

    test('if a mission moved, should link only its events in the project it is in now', async () => {
        const target = await createProjectUsingPost(
            { name: 'audit_target', description: 'target' },
            owner,
        );
        const missionUuid = await createMissionUsingPost(
            { name: 'moving', projectUUID: projectUuid },
            owner,
        );
        expect(
            await statusOf(
                owner,
                'POST',
                `/missions/${missionUuid}/move?projectUUID=${target}`,
            ),
        ).toBe(201);
        const { user: admin } = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        );

        const response = await send(
            admin,
            'GET',
            `/system/audit-log?area=${AuditArea.PROJECT}`,
        );
        const { data } = (await response.json()) as { data: Entry[] };
        const missionEntries = data.filter(
            (entry) => entry.target.kind === 'mission',
        );

        expect(missionEntries.map((entry) => entry.target)).toEqual([
            {
                kind: 'mission',
                uuid: missionUuid,
                name: 'moving',
                project: { uuid: target, name: 'audit_target' },
            },
            {
                kind: 'mission',
                uuid: null,
                name: 'moving',
                project: { uuid: projectUuid, name: 'audit_project' },
            },
        ]);
    });

    test('should record each change of required with the value it replaced', async () => {
        const fieldUuid = await createMetadataTypeUsingPost(
            { name: 'site', type: DataType.STRING },
            owner,
            projectUuid,
        );
        for (const uuids of [[fieldUuid], [], []]) {
            expect(
                await statusOf(
                    owner,
                    'PUT',
                    `/projects/${projectUuid}/metadata-types`,
                    { metadataTypeUUIDs: uuids },
                ),
            ).toBeLessThan(300);
        }

        const updates = ofType(
            await readLog(owner, `/projects/${projectUuid}`),
            ProjectEventType.METADATA_TYPE_UPDATED,
        );

        // the third request changes nothing
        expect(updates.map((entry) => entry.details.required)).toEqual([
            { before: true, after: false },
            { before: false, after: true },
        ]);
    });

    test('if a metadata field is called __proto__, should record its change', async () => {
        const fieldUuid = await createMetadataTypeUsingPost(
            { name: '__proto__', type: DataType.STRING },
            owner,
            projectUuid,
        );
        const missionUuid = await createMissionUsingPost(
            { name: 'proto_mission', projectUUID: projectUuid },
            owner,
        );
        expect(
            await statusOf(owner, 'POST', `/missions/${missionUuid}/metadata`, {
                metadata: { [fieldUuid]: 'value' },
            }),
        ).toBeLessThan(300);

        const [change] = ofType(
            await readLog(owner, `/missions/${missionUuid}`),
            ProjectEventType.MISSION_METADATA_CHANGED,
        );

        expect(Object.entries(change.details.metadata as object)).toEqual([
            ['__proto__', { before: null, after: 'value' }],
        ]);
    });

    test('if metadata is replaced concurrently, should chain each change from the value it replaced', async () => {
        const fieldUuid = await createMetadataTypeUsingPost(
            { name: 'weather', type: DataType.STRING },
            owner,
            projectUuid,
        );
        const missionUuid = await createMissionUsingPost(
            { name: 'busy_mission', projectUUID: projectUuid },
            owner,
        );
        const values = ['sunny', 'rainy', 'sunny', 'rainy', 'sunny', 'rainy'];
        const statuses = await Promise.all(
            values.map((value) =>
                statusOf(owner, 'POST', `/missions/${missionUuid}/metadata`, {
                    metadata: { [fieldUuid]: value },
                }),
            ),
        );
        expect(statuses.every((status) => status < 300)).toBe(true);

        // newest first
        const changes = ofType(
            await readLog(owner, `/missions/${missionUuid}`),
            ProjectEventType.MISSION_METADATA_CHANGED,
        ).map(
            (entry) =>
                (
                    entry.details.metadata as Record<
                        string,
                        { before: unknown; after: unknown }
                    >
                ).weather,
        );
        const saved = await database.query<{ value: string }[]>(
            `SELECT "STRING" AS value FROM metadata WHERE "missionUuid" = $1`,
            [missionUuid],
        );

        expect(changes[0]?.after).toBe(saved[0]?.value);
        for (const [index, change] of changes.entries()) {
            expect(change.before).toBe(changes[index + 1]?.after ?? null);
        }
    });

    test('should record changes to metadata fields', async () => {
        const fieldUuid = await createMetadataTypeUsingPost(
            { name: 'robot', type: DataType.STRING },
            owner,
            projectUuid,
        );
        await send(
            owner,
            'PATCH',
            `/projects/${projectUuid}/metadata-types/${fieldUuid}`,
            { name: 'robot_name', required: true },
        );
        await send(
            owner,
            'DELETE',
            `/projects/${projectUuid}/metadata-types/${fieldUuid}`,
        );

        const entries = await readLog(owner, `/projects/${projectUuid}`);
        expect(
            ofType(entries, ProjectEventType.METADATA_TYPE_CREATED)[0]?.details,
        ).toMatchObject({ name: 'robot', type: DataType.STRING });
        expect(
            ofType(entries, ProjectEventType.METADATA_TYPE_UPDATED)[0]?.details,
        ).toEqual({
            metadataTypeUuid: fieldUuid,
            field: 'robot',
            name: { before: 'robot', after: 'robot_name' },
            required: { before: false, after: true },
        });
        expect(
            ofType(entries, ProjectEventType.METADATA_TYPE_DELETED)[0]?.details,
        ).toMatchObject({ name: 'robot_name', values: 0 });
    });

    test('if a category description is changed concurrently, should chain each change from the value it replaced', async () => {
        const created = await send(owner, 'POST', '/categories', {
            name: 'busy_category',
            projectUUID: projectUuid,
            description: 'first',
        });
        expect(created.status).toBe(201);
        const { uuid } = (await created.json()) as { uuid: string };
        const descriptions = ['second', 'first', 'second', 'first'];
        const statuses = await Promise.all(
            descriptions.map((description) =>
                statusOf(owner, 'PUT', `/categories/${uuid}`, {
                    projectUUID: projectUuid,
                    description,
                }),
            ),
        );
        expect(statuses.every((status) => status < 300)).toBe(true);

        // newest first
        const changes = ofType(
            await readLog(owner, `/projects/${projectUuid}`),
            ProjectEventType.CATEGORY_UPDATED,
        ).map(
            (entry) =>
                entry.details.description as { before: string; after: string },
        );
        const [saved] = await database.query<{ description: string }[]>(
            'SELECT description FROM category WHERE uuid = $1',
            [uuid],
        );

        expect(changes[0]?.after ?? 'first').toBe(saved.description);
        for (const [index, change] of changes.entries()) {
            expect(change.before).toBe(changes[index + 1]?.after ?? 'first');
        }
    });

    test('if a category description changes while its project is being deleted, should wait for the deletion instead of deadlocking', async () => {
        const created = await send(owner, 'POST', '/categories', {
            name: 'deleted_category',
            projectUUID: projectUuid,
            description: 'first',
        });
        expect(created.status).toBe(201);
        const { uuid } = (await created.json()) as { uuid: string };

        // takes the locks in the order deleteProject does, then rolls back
        const deletion = database.createQueryRunner();
        await deletion.connect();
        try {
            await deletion.startTransaction();
            await deletion.query(
                'SELECT uuid FROM project WHERE uuid = $1 FOR UPDATE',
                [projectUuid],
            );
            const edit = statusOf(owner, 'PUT', `/categories/${uuid}`, {
                projectUUID: projectUuid,
                description: 'second',
            });
            await new Promise((resolve) => setTimeout(resolve, 1000));
            await deletion.query(
                'UPDATE category SET "deletedAt" = now() WHERE uuid = $1',
                [uuid],
            );
            await deletion.rollbackTransaction();

            expect(await edit).toBeLessThan(300);
        } finally {
            await deletion.release();
        }
    });

    test('should record a README change by its length and hash, not its text', async () => {
        await send(owner, 'PUT', `/projects/${projectUuid}/readme`, {
            content: 'line one\nline two',
        });
        await send(owner, 'PUT', `/projects/${projectUuid}/readme`, {
            content: 'line one\nline three\nline four',
        });

        const [edit, added] = ofType(
            await readLog(owner, `/projects/${projectUuid}`),
            ProjectEventType.PROJECT_README_CHANGED,
        );
        expect(added.details).toMatchObject({
            readme: { before: null, after: { version: 1, length: 17 } },
        });
        expect(edit.details).toMatchObject({
            readme: {
                before: { version: 1, length: 17 },
                after: { version: 2, length: 29 },
            },
            lines: { added: 2, removed: 1 },
        });
        expect(JSON.stringify(edit.details)).not.toContain('line three');
    });

    test('if the README is deleted twice at once, should record one deletion of the version removed', async () => {
        for (const content of ['first', 'second']) {
            expect(
                await statusOf(
                    owner,
                    'PUT',
                    `/projects/${projectUuid}/readme`,
                    {
                        content,
                    },
                ),
            ).toBe(200);
        }

        const statuses = await Promise.all([
            statusOf(owner, 'DELETE', `/projects/${projectUuid}/readme`),
            statusOf(owner, 'DELETE', `/projects/${projectUuid}/readme`),
        ]);
        expect(statuses.every((status) => status < 300)).toBe(true);

        const deletions = ofType(
            await readLog(owner, `/projects/${projectUuid}`),
            ProjectEventType.PROJECT_README_CHANGED,
        ).filter(
            (entry) =>
                (entry.details.readme as { after: unknown }).after === null,
        );
        expect(deletions).toHaveLength(1);
        expect(deletions[0]?.details).toMatchObject({
            readme: { before: { version: 2, length: 6 }, after: null },
        });
    });

    test('should keep the events readable after the project is deleted', async () => {
        expect(
            await statusOf(owner, 'DELETE', `/projects/${projectUuid}`),
        ).toBe(200);
        const { user: admin } = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        );

        const response = await send(
            admin,
            'GET',
            `/system/audit-log?area=${AuditArea.PROJECT}`,
        );
        const { data } = (await response.json()) as { data: Entry[] };

        expect(data.map((entry) => entry.type)).toEqual([
            ProjectEventType.PROJECT_DELETED,
            ProjectEventType.PROJECT_CREATED,
        ]);
        expect(data[0]).toMatchObject({
            actor: { uuid: owner.uuid },
            target: { kind: 'project', uuid: null, name: 'audit_project' },
        });
    });

    test('if the project row is removed, should keep its events with the name snapshot', async () => {
        await database.query(`DELETE FROM category WHERE "projectUuid" = $1`, [
            projectUuid,
        ]);
        await database.getRepository(ProjectEntity).delete(projectUuid);

        const events = await database
            .getRepository(ProjectEventEntity)
            .find({ relations: { project: true } });

        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({
            type: ProjectEventType.PROJECT_CREATED,
            project: null,
            projectName: 'audit_project',
        });
    });

    test('if a change is made with a personal API key, should record the key and filter the log by it', async () => {
        const created = await send(owner, 'POST', '/api-keys', {
            name: 'laptop',
            expiresAt: new Date(Date.now() + DAY_MS).toISOString(),
            rights: AccessGroupRights.WRITE,
            allProjects: true,
        });
        expect(created.status).toBe(201);
        const { key, apiKey } = (await created.json()) as {
            key: string;
            apiKey: { uuid: string };
        };
        const renamed = await fetch(`${DEFAULT_URL}/projects/${projectUuid}`, {
            method: 'PUT',
            headers: {
                // eslint-disable-next-line @typescript-eslint/naming-convention
                'kleinkram-client-version': appVersion,
                // eslint-disable-next-line @typescript-eslint/naming-convention
                'x-api-key': key,
                // eslint-disable-next-line @typescript-eslint/naming-convention
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: 'audit_project_by_key' }),
        });
        expect(renamed.status).toBe(200);

        const response = await send(
            owner,
            'GET',
            `/projects/${projectUuid}/audit-log?apiKeyUuid=${apiKey.uuid}`,
        );
        expect(response.status).toBe(200);
        const { data } = (await response.json()) as { data: Entry[] };

        expect(data).toEqual([
            expect.objectContaining({
                type: ProjectEventType.PROJECT_RENAMED,
                credential: {
                    kind: AuditCredentialKind.PERSONAL_API_KEY,
                    apiKey: { uuid: apiKey.uuid, name: 'laptop' },
                },
            }),
        ]);
    });

    test('should show the request origin of an entry only to its actor', async () => {
        const { user: member } = await generateAndFetchDatabaseUser(
            'internal',
            'user',
        );
        const group = await database
            .getRepository(AccessGroupEntity)
            .findOneOrFail({ where: { name: member.name } });
        expect(
            await statusOf(
                owner,
                'POST',
                `/access-groups/${group.uuid}/projects`,
                {
                    projects: [
                        { projectUuid, rights: AccessGroupRights.WRITE },
                    ],
                },
            ),
        ).toBeLessThan(300);

        const [ownView] = ofType(
            await readLog(owner, `/projects/${projectUuid}`),
            ProjectEventType.PROJECT_CREATED,
        );
        const [memberView] = ofType(
            await readLog(member, `/projects/${projectUuid}`),
            ProjectEventType.PROJECT_CREATED,
        );

        expect(ownView.userAgent).toEqual(expect.any(String));
        expect(memberView).toMatchObject({ ipAddress: null, userAgent: null });
    });

    test.each([
        ['read', 403, AccessGroupRights.READ],
        ['write', 200, AccessGroupRights.WRITE],
    ] as const)(
        'if a user with %s rights reads the project and mission logs, should answer %i',
        async (_, status, rights) => {
            const { user: member } = await generateAndFetchDatabaseUser(
                'internal',
                'user',
            );
            const group = await database
                .getRepository(AccessGroupEntity)
                .findOneOrFail({ where: { name: member.name } });
            const response = await send(
                owner,
                'POST',
                `/access-groups/${group.uuid}/projects`,
                { projects: [{ projectUuid, rights }] },
            );
            expect(response.status).toBeLessThan(300);
            const missionUuid = await createMissionUsingPost(
                { name: 'guarded_mission', projectUUID: projectUuid },
                owner,
            );
            expect(
                await database
                    .getRepository(MissionEntity)
                    .existsBy({ uuid: missionUuid }),
            ).toBe(true);

            const projectLog = await send(
                member,
                'GET',
                `/projects/${projectUuid}/audit-log`,
            );
            const missionLog = await send(
                member,
                'GET',
                `/missions/${missionUuid}/audit-log`,
            );

            expect(projectLog.status).toBe(status);
            expect(missionLog.status).toBe(status);
        },
    );
});
