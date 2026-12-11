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
