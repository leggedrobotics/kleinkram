import { UserEntity } from '@kleinkram/backend-common';
import { DataType, UserRole } from '@kleinkram/shared';
import {
    createMetadataTypeUsingPost,
    createMissionUsingPost,
    createProjectUsingPost,
    getAuthHeaders,
} from '../../utils/api-calls';
import {
    getUserFromDatabase,
    mockDatabaseUser,
} from '../../utils/database-utilities';
import { setupDatabaseHooks } from '../../utils/test-helpers';
import { DEFAULT_URL } from '../utilities';

interface TestMetadataType {
    uuid: string;
    name: string;
    datatype: DataType;
    required: boolean;
}

interface TestProject {
    metadataTypes: TestMetadataType[];
    requiredMetadataTypes: TestMetadataType[];
    requiredTags: TestMetadataType[];
}

const jsonHeaders = (user: UserEntity): Record<string, string> => ({
    ...getAuthHeaders(user),
    // eslint-disable-next-line @typescript-eslint/naming-convention
    'Content-Type': 'application/json',
});

const createProject = async (
    user: UserEntity,
    fields: Record<string, unknown> = {},
): Promise<string> =>
    createProjectUsingPost(
        {
            name: `metadata_types_project_${String(Date.now())}_${String(Math.floor(Math.random() * 1e6))}`,
            description: 'Test project',
            ...fields,
        },
        user,
    );

const setup = async (): Promise<{
    user: UserEntity;
    projectUuid: string;
    metadataTypeUuid: string;
}> => {
    const userUuid = await mockDatabaseUser(
        'metadata-types@leggedrobotics.com',
        'Metadata Types User',
        UserRole.ADMIN,
    );
    const user = await getUserFromDatabase(userUuid);
    const projectUuid = await createProject(user);
    const metadataTypeUuid = await createMetadataTypeUsingPost(
        { type: DataType.STRING, name: 'robot', required: true },
        user,
        projectUuid,
    );
    return { user, projectUuid, metadataTypeUuid };
};

const getProject = async (
    user: UserEntity,
    projectUuid: string,
): Promise<TestProject> => {
    const response = await fetch(`${DEFAULT_URL}/projects/${projectUuid}`, {
        method: 'GET',
        headers: getAuthHeaders(user),
    });
    expect(response.status).toBe(200);
    return (await response.json()) as TestProject;
};

const getRequiredMetadataTypeUuids = async (
    user: UserEntity,
    projectUuid: string,
): Promise<string[]> => {
    const project = await getProject(user, projectUuid);
    return project.requiredMetadataTypes.map(
        (metadataType) => metadataType.uuid,
    );
};

const request = async (
    user: UserEntity,
    method: string,
    path: string,
    body?: unknown,
): Promise<Response> =>
    fetch(`${DEFAULT_URL}${path}`, {
        method,
        headers: jsonHeaders(user),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

const putMetadataTypes = async (
    user: UserEntity,
    projectUuid: string,
    body: unknown,
): Promise<Response> =>
    request(user, 'PUT', `/projects/${projectUuid}/metadata-types`, body);

/**
 * Metadata types are fields of one project. `POST/PATCH/DELETE
 * /projects/:uuid/metadata-types` edit them, `/copy` copies another
 * project's fields, and `PUT` sets which fields are required.
 */
describe('Project metadata fields', () => {
    setupDatabaseHooks();

    test('should list the fields of a project', async () => {
        const { user, projectUuid, metadataTypeUuid } = await setup();

        const response = await request(
            user,
            'GET',
            `/projects/${projectUuid}/metadata-types`,
        );
        expect(response.status).toBe(200);
        const types = (await response.json()) as TestMetadataType[];
        expect(types).toEqual([
            expect.objectContaining({
                uuid: metadataTypeUuid,
                name: 'robot',
                datatype: DataType.STRING,
                required: true,
            }),
        ]);
    });

    test('should create a project with its fields', async () => {
        const { user } = await setup();

        const projectUuid = await createProject(user, {
            metadataTypes: [
                { name: 'robot', type: DataType.STRING, required: true },
                { name: 'speed', type: DataType.NUMBER },
            ],
        });

        const project = await getProject(user, projectUuid);
        expect(
            project.metadataTypes.map((type) => [type.name, type.required]),
        ).toEqual(
            expect.arrayContaining([
                ['robot', true],
                ['speed', false],
            ]),
        );
        expect(project.requiredMetadataTypes.map((type) => type.name)).toEqual([
            'robot',
        ]);
    });

    test('should allow the same name with another type in another project', async () => {
        const { user } = await setup();
        const otherProjectUuid = await createProject(user);

        const response = await request(
            user,
            'POST',
            `/projects/${otherProjectUuid}/metadata-types`,
            { name: 'robot', type: DataType.NUMBER },
        );
        expect(response.status).toBe(201);
        const created = (await response.json()) as TestMetadataType;
        expect(created.datatype).toBe(DataType.NUMBER);
    });

    test('should reject a second field whose name differs only in case', async () => {
        const { user, projectUuid } = await setup();

        const response = await request(
            user,
            'POST',
            `/projects/${projectUuid}/metadata-types`,
            { name: 'Robot', type: DataType.NUMBER },
        );
        expect(response.status).toBe(409);
    });

    test('should reject a field without a name or with an unknown type', async () => {
        const { user, projectUuid } = await setup();

        const noName = await request(
            user,
            'POST',
            `/projects/${projectUuid}/metadata-types`,
            { type: DataType.STRING },
        );
        expect(noName.status).toBe(400);

        const badType = await request(
            user,
            'POST',
            `/projects/${projectUuid}/metadata-types`,
            { name: 'weather', type: 'COLOR' },
        );
        expect(badType.status).toBe(400);
    });

    test('should rename a field and change its type while no mission uses it', async () => {
        const { user, projectUuid, metadataTypeUuid } = await setup();

        const response = await request(
            user,
            'PATCH',
            `/projects/${projectUuid}/metadata-types/${metadataTypeUuid}`,
            { name: 'robot_id', type: DataType.NUMBER, required: false },
        );
        expect(response.status).toBe(200);
        const updated = (await response.json()) as TestMetadataType;
        expect(updated).toEqual(
            expect.objectContaining({
                uuid: metadataTypeUuid,
                name: 'robot_id',
                datatype: DataType.NUMBER,
                required: false,
            }),
        );
    });

    test('should not change the type of a field that has values', async () => {
        const { user, projectUuid, metadataTypeUuid } = await setup();
        await createMissionUsingPost(
            {
                name: `metadata_types_mission_${String(Date.now())}`,
                projectUUID: projectUuid,
                metadata: { [metadataTypeUuid]: 'ANYmal' },
            },
            user,
        );

        const typeChange = await request(
            user,
            'PATCH',
            `/projects/${projectUuid}/metadata-types/${metadataTypeUuid}`,
            { type: DataType.NUMBER },
        );
        expect(typeChange.status).toBe(409);

        // a rename keeps the values
        const rename = await request(
            user,
            'PATCH',
            `/projects/${projectUuid}/metadata-types/${metadataTypeUuid}`,
            { name: 'robot_name' },
        );
        expect(rename.status).toBe(200);
    });

    test('should delete a field that missions use only with force', async () => {
        const { user, projectUuid, metadataTypeUuid } = await setup();
        await createMissionUsingPost(
            {
                name: `metadata_types_mission_${String(Date.now())}`,
                projectUUID: projectUuid,
                metadata: { [metadataTypeUuid]: 'ANYmal' },
            },
            user,
        );

        const path = `/projects/${projectUuid}/metadata-types/${metadataTypeUuid}`;
        const refused = await request(user, 'DELETE', path);
        expect(refused.status).toBe(409);
        const forced = await request(user, 'DELETE', `${path}?force=true`);
        expect(forced.status).toBe(200);

        const project = await getProject(user, projectUuid);
        expect(project.metadataTypes).toEqual([]);
    });

    test('should delete an unused field given an uppercase uuid', async () => {
        const { user, projectUuid, metadataTypeUuid } = await setup();

        const response = await request(
            user,
            'DELETE',
            `/projects/${projectUuid}/metadata-types/${metadataTypeUuid.toUpperCase()}`,
        );
        expect(response.status).toBe(200);
        expect(await getRequiredMetadataTypeUuids(user, projectUuid)).toEqual(
            [],
        );
    });

    test("should not edit another project's field through this project", async () => {
        const { user, metadataTypeUuid } = await setup();
        const otherProjectUuid = await createProject(user);

        const response = await request(
            user,
            'PATCH',
            `/projects/${otherProjectUuid}/metadata-types/${metadataTypeUuid}`,
            { name: 'hijacked' },
        );
        expect(response.status).toBe(404);
    });

    test('should copy the fields of another project and skip existing names', async () => {
        const { user, projectUuid: sourceUuid } = await setup();
        await createMetadataTypeUsingPost(
            { type: DataType.NUMBER, name: 'speed' },
            user,
            sourceUuid,
        );
        const targetUuid = await createProject(user, {
            metadataTypes: [{ name: 'ROBOT', type: DataType.NUMBER }],
        });

        const response = await request(
            user,
            'POST',
            `/projects/${targetUuid}/metadata-types/copy`,
            { sourceProjectUUID: sourceUuid },
        );
        expect(response.status).toBe(201);
        const copied = (await response.json()) as TestMetadataType[];
        expect(copied.map((type) => type.name)).toEqual(['speed']);

        const target = await getProject(user, targetUuid);
        const names = target.metadataTypes.map((type) => type.name);
        expect(names).toHaveLength(2);
        expect(names).toEqual(expect.arrayContaining(['ROBOT', 'speed']));
    });
});

/**
 * `PUT /projects/:uuid/metadata-types` sets which of the project's fields
 * are required. A body that names neither `metadataTypeUUIDs` nor
 * `tagTypeUUIDs` (`{}`, or one that only carries a misspelled key) must be
 * rejected instead of silently making every field optional.
 */
describe('Project required metadata fields', () => {
    setupDatabaseHooks();

    test('PUT with an empty body is rejected and does not clear the project', async () => {
        const { user, projectUuid, metadataTypeUuid } = await setup();

        const response = await putMetadataTypes(user, projectUuid, {});
        expect(response.status).toBe(400);

        expect(await getRequiredMetadataTypeUuids(user, projectUuid)).toEqual([
            metadataTypeUuid,
        ]);
    });

    test('PUT with only a misspelled key is rejected and does not clear the project', async () => {
        const { user, projectUuid, metadataTypeUuid } = await setup();

        const response = await putMetadataTypes(user, projectUuid, {
            metadataTypeUuids: [metadataTypeUuid],
        });
        expect(response.status).toBe(400);

        expect(await getRequiredMetadataTypeUuids(user, projectUuid)).toEqual([
            metadataTypeUuid,
        ]);
    });

    test('PUT with an explicit empty array makes every field optional', async () => {
        const { user, projectUuid } = await setup();

        const response = await putMetadataTypes(user, projectUuid, {
            metadataTypeUUIDs: [],
        });
        expect(response.status).toBe(200);

        expect(await getRequiredMetadataTypeUuids(user, projectUuid)).toEqual(
            [],
        );
        // the field itself stays
        const project = await getProject(user, projectUuid);
        expect(project.metadataTypes).toHaveLength(1);
    });

    test('PUT still accepts the deprecated tagTypeUUIDs alias', async () => {
        const { user, projectUuid, metadataTypeUuid } = await setup();
        await putMetadataTypes(user, projectUuid, { metadataTypeUUIDs: [] });

        const response = await putMetadataTypes(user, projectUuid, {
            tagTypeUUIDs: [metadataTypeUuid],
        });
        expect(response.status).toBe(200);

        expect(await getRequiredMetadataTypeUuids(user, projectUuid)).toEqual([
            metadataTypeUuid,
        ]);
    });

    test('PUT rejects values that are not uuids', async () => {
        const { user, projectUuid } = await setup();

        const response = await putMetadataTypes(user, projectUuid, {
            metadataTypeUUIDs: ['not-a-uuid'],
        });
        expect(response.status).toBe(400);
    });

    test("PUT rejects another project's field", async () => {
        const { user, projectUuid, metadataTypeUuid } = await setup();
        const otherProjectUuid = await createProject(user);

        const response = await putMetadataTypes(user, otherProjectUuid, {
            metadataTypeUUIDs: [metadataTypeUuid],
        });
        expect(response.status).toBe(400);
        expect(await getRequiredMetadataTypeUuids(user, projectUuid)).toEqual([
            metadataTypeUuid,
        ]);
    });

    // `requiredTags` is the deprecated name of `requiredMetadataTypes`; old
    // clients use it until 1.0, both in requests and in responses.
    test('project responses contain the deprecated requiredTags alias', async () => {
        const { user, projectUuid, metadataTypeUuid } = await setup();

        const project = await getProject(user, projectUuid);
        expect(project.requiredMetadataTypes.map((m) => m.uuid)).toEqual([
            metadataTypeUuid,
        ]);
        expect(project.requiredTags).toEqual(project.requiredMetadataTypes);
    });

    test('a project created with requiredTags copies those fields as required', async () => {
        const { user, metadataTypeUuid } = await setup();

        const projectUuid = await createProject(user, {
            requiredTags: [metadataTypeUuid],
        });

        const project = await getProject(user, projectUuid);
        const required = project.requiredMetadataTypes;
        expect(required.map((type) => type.name)).toEqual(['robot']);
        // a copy, owned by the new project
        expect(required[0]?.uuid).not.toBe(metadataTypeUuid);
    });
});
