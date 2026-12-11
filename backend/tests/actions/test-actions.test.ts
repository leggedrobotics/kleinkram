import { ActionDto } from '@kleinkram/api-dto/types/actions/action.dto';
import { CreateTemplateDto } from '@kleinkram/api-dto/types/actions/create-template.dto';
import {
    AccessGroupEntity,
    ActionEntity,
    ActionTemplateEntity,
    MissionEntity,
    ProjectEntity,
    UserEntity,
    WorkerEntity,
} from '@kleinkram/backend-common';
import { AccessGroupRights, ActionState } from '@kleinkram/shared';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../auth/utilities';
import {
    createMissionUsingPost,
    createProjectUsingPost,
    HeaderCreator,
} from '../utils/api-calls';
import { clearAllData, database } from '../utils/database-utilities';

const submitTestAction = async (): Promise<string> => {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
    const headers = new HeaderCreator(globalThis.creator);
    headers.addHeader('Content-Type', 'application/json');
    const submitResponse = await fetch(`${DEFAULT_URL}/actions`, {
        method: 'POST',
        headers: headers.getHeaders(),
        body: JSON.stringify({
            missionUUID: globalThis.missionUuid,
            templateUUID: globalThis.templateUuid,
        }),
    });
    expect(submitResponse.status).toBe(201);
    const { actionUUID } = (await submitResponse.json()) as {
        actionUUID: string;
    };
    return actionUUID;
};

// Each test submits its own action: the mission and template are
// created anew before every test.
const fetchLogsOfNewAction = async (parameters: Record<string, string>) => {
    const actionUuid = await submitTestAction();
    return fetch(
        `${DEFAULT_URL}/actions/${actionUuid}/logs?${new URLSearchParams(
            parameters,
        ).toString()}`,
        {
            // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
            headers: new HeaderCreator(globalThis.creator).getHeaders(),
        },
    );
};

describe('Verify Action (Templates & Runs)', () => {
    // Helper to create a template via API (simulating frontend behavior)
    const createTemplateViaApi = async (
        user: UserEntity,
        dto: CreateTemplateDto,
        // eslint-disable-next-line unicorn/consistent-function-scoping
    ) => {
        const headersBuilder = new HeaderCreator(user);
        headersBuilder.addHeader('Content-Type', 'application/json');

        const response = await fetch(`${DEFAULT_URL}/templates`, {
            method: 'POST',
            headers: headersBuilder.getHeaders(),
            body: JSON.stringify(dto),
        });

        if (response.status >= 300) {
            throw new Error(
                // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
                `Failed to create template: ${response.status} ${response.statusText}`,
            );
        }
        // eslint-disable-next-line @typescript-eslint/no-unsafe-return
        return response.json();
    };

    beforeAll(async () => {
        await database.initialize();
        await clearAllData();

        console.log(`[DEBUG]: Global url: ${DEFAULT_URL}`);

        // Create internal user (Creator)
        ({
            user: globalThis.creator as UserEntity,
            // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
            token: globalThis.creator.token,
            // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
            response: globalThis.creator.Response,
        } = await generateAndFetchDatabaseUser('internal', 'user'));

        // Create 2nd internal user (Standard User)
        ({
            user: globalThis.user as UserEntity,
            token: globalThis.userToken,
            response: globalThis.userResponse,
        } = await generateAndFetchDatabaseUser('internal', 'user'));

        // Create external user
        ({
            user: globalThis.externalUser as UserEntity,
            // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
            token: globalThis.externalUser.token,
            // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
            response: globalThis.externalUser.response,
        } = await generateAndFetchDatabaseUser('external', 'user'));

        // Create admin user
        ({
            user: globalThis.admin as UserEntity,
            // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
            token: globalThis.admin.token,
            // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
            response: globalThis.admin.response,
        } = await generateAndFetchDatabaseUser('internal', 'admin'));

        // Initialize queue for this worker
        // await new Promise((resolve) => setTimeout(resolve, 35000));
    });

    beforeEach(async () => {
        // 1. Setup Access Groups
        const accessGroupRepository =
            database.getRepository<AccessGroupEntity>(AccessGroupEntity);
        const accessGroupCreator = await accessGroupRepository.findOneOrFail({
            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
            where: { name: globalThis.creator.name },
        });
        const accessGroupUser = await accessGroupRepository.findOneOrFail({
            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
            where: { name: globalThis.user.name },
        });

        // Create Worker
        const workerRepo = database.getRepository(WorkerEntity);
        const worker = workerRepo.create({
            // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
            identifier: `test-worker-actions-id-${Date.now()}`,
            hostname: 'test-host-actions',
            reachable: true,
            lastSeen: new Date(),
            cpuMemory: 1000,
            cpuCores: 4,
            cpuModel: 'test-cpu',
            storage: 1000,
            gpuMemory: -1,
        });
        await workerRepo.save(worker);

        // 2. Generate Project
        // Creator has DELETE rights, User has CREATE rights
        globalThis.projectUuid = await createProjectUsingPost(
            {
                name: 'test_project',
                description: 'This is a test project',
                requiredMetadataTypes: [],
                accessGroups: [
                    {
                        rights: AccessGroupRights.DELETE,
                        accessGroupUUID: accessGroupCreator.uuid,
                    },
                    {
                        rights: AccessGroupRights.CREATE,
                        accessGroupUUID: accessGroupUser.uuid,
                    },
                ],
            },
            // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
            globalThis.creator,
        );

        // 3. Create Mission
        globalThis.missionUuid = await createMissionUsingPost(
            {
                name: 'test_mission',
                projectUUID: globalThis.projectUuid,
                metadata: {},
                ignoreMissingMetadata: true,
            },
            // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
            globalThis.creator,
        );

        // 4. Create Action Template (Using the new API endpoint)
        const templateDto: CreateTemplateDto = {
            name: 'test_action_template',
            description: 'Test action template used in integration test',
            command: '',
            cpuCores: 2,
            cpuMemory: 2,
            entrypoint: 'd',
            gpuMemory: -1,
            dockerImage: 'rslethz/action:python-template-latest',
            accessRights: AccessGroupRights.DELETE, // Restricted rights
            maxRuntime: 1,
        };

        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        const createdTemplate = await createTemplateViaApi(
            // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
            globalThis.creator,
            templateDto,
        );
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
        globalThis.templateUuid = createdTemplate.uuid;

        console.log(
            `[DEBUG]: Template created with UUID: ${globalThis.templateUuid}`,
        );
    });

    afterEach(async () => {
        // Cleanup entities
        const repos = [
            { name: 'Actions', entity: ActionEntity },
            { name: 'Templates', entity: ActionTemplateEntity },
            { name: 'Missions', entity: MissionEntity },
            { name: 'Projects', entity: ProjectEntity },
        ];

        for (const repo of repos) {
            const repository = database.getRepository(repo.entity);
            const items = await repository.find();
            if (items.length > 0) {
                await repository.remove(items);
            }
            console.log(`[DEBUG]: All ${repo.name} removed.`);
        }
    });

    afterAll(async () => {
        await clearAllData();
        await database.destroy();
    });

    test('if a internal user with rights can create a action template', async () => {
        // Verification is essentially done in beforeEach, but we verify DB state here
        const templateRepository =
            database.getRepository<ActionTemplateEntity>(ActionTemplateEntity);
        const template = await templateRepository.findOneOrFail({
            where: { uuid: globalThis.templateUuid },
        });

        expect(template.name).toBe('test_action_template');
        expect(template.image_name).toBe(
            'rslethz/action:python-template-latest',
        );
    });

    test('if a internal user with rights can submit (dispatch) an action', async () => {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
        const headersBuilder = new HeaderCreator(globalThis.creator);
        headersBuilder.addHeader('Content-Type', 'application/json');

        // New Endpoint: POST /actions
        const response = await fetch(`${DEFAULT_URL}/actions`, {
            method: 'POST',
            headers: headersBuilder.getHeaders(),
            body: JSON.stringify({
                missionUUID: globalThis.missionUuid,
                templateUUID: globalThis.templateUuid,
            }),
        });

        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        const json = await response.json();
        expect(response.status).toBeLessThan(300);
        expect(json).toHaveProperty('actionUUID');
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
        const uuid = json.actionUUID;
        console.log('[DEBUG] Assigned UUID:', uuid);

        // Verify in DB
        const actionRepo = database.getRepository(ActionEntity);
        const savedAction = await actionRepo.findOne({
            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
            where: { uuid },
        });
        expect(savedAction).not.toBeNull();
    });

    test('if a user can view details of a submitted action', async () => {
        // Debug: Check /users/me
        const meResponse = await fetch(`${DEFAULT_URL}/users/me`, {
            method: 'GET',
            // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
            headers: new HeaderCreator(globalThis.creator).getHeaders(),
        });
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        const me = await meResponse.json();
        console.log('[DEBUG] /users/me:', me);

        // 1. Submit Action first
        // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
        const headers = new HeaderCreator(globalThis.creator);
        headers.addHeader('Content-Type', 'application/json');
        const submitResponse = await fetch(`${DEFAULT_URL}/actions`, {
            method: 'POST',
            headers: headers.getHeaders(),
            body: JSON.stringify({
                missionUUID: globalThis.missionUuid,
                templateUUID: globalThis.templateUuid,
            }),
        });
        if (submitResponse.status !== 201) {
            const errorText = await submitResponse.text();
            console.log('[DEBUG] Submit error:', errorText);
        }
        expect(submitResponse.status).toBe(201);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        const submitJson = await submitResponse.json();
        console.log('[DEBUG] Submit JSON:', submitJson);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        const { actionUUID: uuid } = submitJson;

        // 2. Fetch Details (GET /actions/:uuid)
        // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
        const detailsResponse = await fetch(`${DEFAULT_URL}/actions/${uuid}`, {
            method: 'GET',
            // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
            headers: new HeaderCreator(globalThis.creator).getHeaders(),
        });

        if (detailsResponse.status !== 200) {
            console.log('[DEBUG] Details error:', await detailsResponse.text());
        }
        expect(detailsResponse.status).toBe(200);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        const details: ActionDto = await detailsResponse.json();
        expect(details.uuid).toBe(uuid);
        expect(details.template.name).toBe('test_action_template');
    });

    test('if a user can get logs of a submitted action', async () => {
        // 1. Submit Action first
        // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
        const headers = new HeaderCreator(globalThis.creator);
        headers.addHeader('Content-Type', 'application/json');
        const submitResponse = await fetch(`${DEFAULT_URL}/actions`, {
            method: 'POST',
            headers: headers.getHeaders(),
            body: JSON.stringify({
                missionUUID: globalThis.missionUuid,
                templateUUID: globalThis.templateUuid,
            }),
        });
        expect(submitResponse.status).toBe(201);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        const { actionUUID: uuid } = await submitResponse.json();

        // 2. Fetch Logs (GET /actions/:uuid/logs)
        const logsResponse = await fetch(
            // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
            `${DEFAULT_URL}/actions/${uuid}/logs?skip=0&take=10`,
            {
                method: 'GET',
                // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
                headers: new HeaderCreator(globalThis.creator).getHeaders(),
            },
        );

        expect(logsResponse.status).toBe(200);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        const logs = await logsResponse.json();
        expect(logs).toHaveProperty('data');
        expect(logs).toHaveProperty('count');
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        expect(Array.isArray(logs.data)).toBe(true);
        // If there are logs, verify their structure
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        if (logs.data.length > 0) {
            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
            const log = logs.data[0];
            expect(log).toHaveProperty('timestamp');
            expect(log).toHaveProperty('message');
            expect(log).toHaveProperty('type');
        }
    });

    describe('log filters', () => {
        test('if the search contains quotes and backslashes, should return 200', async () => {
            const response = await fetchLogsOfNewAction({
                search: String.raw`x" | line_format "{{.foo}}\ C:\tmp`,
            });
            expect(response.status).toBe(200);
        });

        test('if the level is stdout or stderr, should return 200', async () => {
            for (const level of ['stdout', 'stderr']) {
                const response = await fetchLogsOfNewAction({ level });
                expect(response.status).toBe(200);
            }
        });

        test('if the level is not stdout or stderr, should return 400', async () => {
            const response = await fetchLogsOfNewAction({
                level: 'stdout" | line_format "x',
            });
            expect(response.status).toBe(400);
        });
    });

    test('if a user can batch submit actions', async () => {
        // POST /actions/batch
        // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
        const headers = new HeaderCreator(globalThis.creator);
        headers.addHeader('Content-Type', 'application/json');
        const response = await fetch(`${DEFAULT_URL}/actions/batch`, {
            method: 'POST',
            headers: headers.getHeaders(),
            body: JSON.stringify({
                missionUUIDs: [globalThis.missionUuid],
                templateUUID: globalThis.templateUuid,
            }),
        });

        expect(response.status).toBe(201);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        const json = await response.json();
        expect(Array.isArray(json)).toBe(true);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        expect(json.length).toBe(1);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        expect(json[0]).toHaveProperty('actionUUID');
    });

    test('if a user can list all actions', async () => {
        // GET /actions
        const response = await fetch(`${DEFAULT_URL}/actions?skip=0&take=10`, {
            method: 'GET',
            // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
            headers: new HeaderCreator(globalThis.creator).getHeaders(),
        });

        expect(response.status).toBe(200);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        const json = await response.json();
        expect(json).toHaveProperty('data');
        expect(json).toHaveProperty('count');
    });

    test('if a user can list actions with sortBy, sortDirection, and templateName', async () => {
        const headers = new HeaderCreator(globalThis.creator as UserEntity);
        headers.addHeader('Content-Type', 'application/json');
        const submitResponse = await fetch(`${DEFAULT_URL}/actions`, {
            method: 'POST',
            headers: headers.getHeaders(),
            body: JSON.stringify({
                missionUUID: globalThis.missionUuid,
                templateUUID: globalThis.templateUuid,
            }),
        });
        expect(submitResponse.status).toBe(201);

        const response = await fetch(
            `${DEFAULT_URL}/actions?take=100&skip=0&sortBy=createdAt&sortDirection=DESC&templateName=Run`,
            {
                method: 'GET',
                headers: new HeaderCreator(
                    globalThis.creator as UserEntity,
                ).getHeaders(),
            },
        );
        await response.json();
        expect(response.status).toBe(200);
    });

    test('if a user can sort actions by every column of the actions table', async () => {
        for (const sortBy of [
            'createdAt',
            'updatedAt',
            'state',
            'state_cause',
            'mission.name',
            'template.name',
            'template.image_name',
            'creator.name',
        ]) {
            const response = await fetch(
                `${DEFAULT_URL}/actions?take=10&skip=0&sortBy=${sortBy}&sortDirection=ASC`,
                {
                    method: 'GET',
                    headers: new HeaderCreator(
                        globalThis.creator as UserEntity,
                    ).getHeaders(),
                },
            );
            expect(response.status).toBe(200);
        }
    });

    test('if sortBy is rejected when it is not a known sort key', async () => {
        for (const sortBy of [
            'password',
            // inherited from Object.prototype, not a sort key
            'constructor',
            '__proto__',
            // a SQL expression that would leak data through the sort order
            '(SELECT CASE WHEN substr(apikey."displayHint",1,1)=\'k\' THEN action.createdAt END FROM apikey LIMIT 1)',
        ]) {
            const response = await fetch(
                `${DEFAULT_URL}/actions?take=10&skip=0&sortBy=${encodeURIComponent(sortBy)}&sortDirection=ASC`,
                {
                    method: 'GET',
                    headers: new HeaderCreator(
                        globalThis.creator as UserEntity,
                    ).getHeaders(),
                },
            );
            expect(response.status).toBe(405);
        }
    });

    test('if a user with DELETE rights can delete an action run', async () => {
        // 1. Submit Action
        // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
        const headers = new HeaderCreator(globalThis.creator);
        headers.addHeader('Content-Type', 'application/json');
        const submitResponse = await fetch(`${DEFAULT_URL}/actions`, {
            method: 'POST',
            headers: headers.getHeaders(),
            body: JSON.stringify({
                missionUUID: globalThis.missionUuid,
                templateUUID: globalThis.templateUuid,
            }),
        });
        expect(submitResponse.status).toBe(201);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        const { actionUUID: uuid } = await submitResponse.json();

        // Force update action state to DONE so it can be deleted
        const actionRepo = database.getRepository(ActionEntity);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        await actionRepo.update({ uuid }, { state: ActionState.DONE });

        // 2. Delete Action (DELETE /actions/:uuid)
        // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
        const deleteResponse = await fetch(`${DEFAULT_URL}/actions/${uuid}`, {
            method: 'DELETE',
            // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
            headers: new HeaderCreator(globalThis.creator).getHeaders(),
        });

        expect(deleteResponse.status).toBe(200);

        // 3. Verify deletion in DB
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        const deletedAction = await actionRepo.findOne({ where: { uuid } });
        expect(deletedAction).toBeNull();
    });

    test('if an admin can list all action templates', async () => {
        // New Endpoint: GET /templates
        const response = await fetch(
            `${DEFAULT_URL}/templates?skip=0&take=10`,
            {
                method: 'GET',
                // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
                headers: new HeaderCreator(globalThis.admin).getHeaders(),
            },
        );

        expect(response.status).toBe(200);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        const json = await response.json();
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        expect(json.data.length).toBeGreaterThanOrEqual(1);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        expect(json.data[0].name).toBe('test_action_template');
    });

    // Permission Test Example
    test('if a user WITHOUT rights cannot delete an action', async () => {
        // 1. Creator submits action (Creator has DELETE rights on project)
        // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
        const headers = new HeaderCreator(globalThis.creator);
        headers.addHeader('Content-Type', 'application/json');
        const submitResponse = await fetch(`${DEFAULT_URL}/actions`, {
            method: 'POST',
            headers: headers.getHeaders(),
            body: JSON.stringify({
                missionUUID: globalThis.missionUuid,
                templateUUID: globalThis.templateUuid,
            }),
        });
        if (submitResponse.status !== 201) {
            const errorText = await submitResponse.text();
            console.log('[DEBUG] Submit error:', errorText);
        }
        expect(submitResponse.status).toBe(201);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        const { actionUUID: uuid } = await submitResponse.json();

        // Force update action state to DONE so it can be deleted
        const actionRepo = database.getRepository(ActionEntity);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        await actionRepo.update({ uuid }, { state: ActionState.DONE });

        // 2. External User tries to delete it (Assuming External has no rights)
        // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
        const deleteResponse = await fetch(`${DEFAULT_URL}/actions/${uuid}`, {
            method: 'DELETE',
            // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
            headers: new HeaderCreator(globalThis.externalUser).getHeaders(),
        });

        expect(deleteResponse.status).toBe(403); // Assuming Forbidden
    });
});
