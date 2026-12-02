import { appVersion } from '@/app-version';
import {
    ActionEntity,
    ActionTemplateEntity,
    ActionTriggerEntity,
    FileEntity,
    FileEventEntity,
    ProjectEntity,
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
    RECOVER_MCAP_TEMPLATE_NAME,
    RECOVER_MCAP_TEMPLATE_UUID,
    TriggerType,
} from '@kleinkram/shared';
import * as fs from 'node:fs';
import { DEFAULT_URL } from '../auth/utilities';
import {
    createMissionUsingPost,
    createProjectUsingPost,
    getAuthHeaders,
    uploadFile,
} from '../utils/api-calls';
import { database } from '../utils/database-utilities';
import {
    createActionApiKey,
    createMockWorker,
    setupDatabaseHooks,
    setupTestEnvironment,
} from '../utils/test-helpers';

/** The row `AutoRecoverMcap1796300000000` seeds; tests start from empty tables. */
const seedRecoverTemplate = async (creator: UserEntity): Promise<void> => {
    const repository = database.getRepository(ActionTemplateEntity);
    await repository.save(
        repository.create({
            uuid: RECOVER_MCAP_TEMPLATE_UUID,
            name: RECOVER_MCAP_TEMPLATE_NAME,
            description: 'Recovers corrupted MCAP files',
            // eslint-disable-next-line @typescript-eslint/naming-convention
            image_name: 'rslethz/action:recover-mcap-latest',
            creator,
            cpuCores: 1,
            cpuMemory: 1,
            gpuMemory: -1,
            maxRuntime: 1,
            accessRights: AccessGroupRights.WRITE,
            isSystem: true,
        }),
    );
};

const recoveryTriggers = (
    projectUuid: string,
): Promise<ActionTriggerEntity[]> =>
    database.getRepository(ActionTriggerEntity).find({
        where: { projectUuid, type: TriggerType.CORRUPTED_FILE },
    });

/** Answers the status code. */
const updateProject = (
    user: UserEntity,
    projectUuid: string,
    autoRecoverMcap: boolean,
): Promise<number> =>
    fetch(`${DEFAULT_URL}/projects/${projectUuid}`, {
        method: 'PUT',
        headers: {
            ...getAuthHeaders(user),
            // eslint-disable-next-line @typescript-eslint/naming-convention
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({
            name: 'toggled',
            description: 'desc',
            autoRecoverMcap,
        }),
    }).then((response) => response.status);

const createFile = (
    missionUuid: string,
    creator: UserEntity,
    filename: string,
    state: FileState,
    type = FileType.MCAP,
): Promise<FileEntity> =>
    insertFile(
        database.getRepository(FileEntity).manager,
        buildFile({
            filename,
            mission: { uuid: missionUuid },
            creator: { uuid: creator.uuid },
            date: new Date(),
            type,
            size: 1024,
            state,
        }),
    );

const isKeptForever = (fileUuid: string): Promise<boolean | undefined> =>
    database
        .getRepository(FileEntity)
        .findOneByOrFail({ uuid: fileUuid })
        .then((file) => file.activeVersion?.keepForever);

const recover = (user: UserEntity, fileUuid: string): Promise<Response> =>
    fetch(`${DEFAULT_URL}/files/${fileUuid}/recover`, {
        method: 'POST',
        headers: getAuthHeaders(user),
    });

const recoverStatus = (user: UserEntity, fileUuid: string): Promise<number> =>
    recover(user, fileUuid).then((response) => response.status);

describe('MCAP recovery', () => {
    setupDatabaseHooks();

    describe('project setting', () => {
        test('a new project gets the recovery trigger', async () => {
            const { user, projectUuid } = await setupTestEnvironment();
            // the template did not exist when the project was created
            expect(await recoveryTriggers(projectUuid)).toHaveLength(0);

            await seedRecoverTemplate(user);
            const second = await createProjectUsingPost(
                {
                    name: 'second_project',
                    description: 'desc',
                    requiredMetadataTypes: [],
                },
                user,
            );
            const triggers = await recoveryTriggers(second);
            expect(triggers).toHaveLength(1);
            expect(triggers[0]?.templateUuid).toBe(RECOVER_MCAP_TEMPLATE_UUID);
            expect(triggers[0]?.missionUuid).toBeNull();
            expect(triggers[0]?.creatorUuid).toBe(user.uuid);
        });

        test('a project created without recovery gets no trigger', async () => {
            const { user } = await setupTestEnvironment();
            await seedRecoverTemplate(user);
            const projectUuid = await createProjectUsingPost(
                {
                    name: 'no_recovery',
                    description: 'desc',
                    requiredMetadataTypes: [],
                    autoRecoverMcap: false,
                },
                user,
            );
            expect(await recoveryTriggers(projectUuid)).toHaveLength(0);
            const project = await database
                .getRepository(ProjectEntity)
                .findOneByOrFail({ uuid: projectUuid });
            expect(project.autoRecoverMcap).toBe(false);
        });

        test('turning the setting off and on removes and adds the trigger', async () => {
            const { user } = await setupTestEnvironment();
            await seedRecoverTemplate(user);
            const projectUuid = await createProjectUsingPost(
                {
                    name: 'toggled',
                    description: 'desc',
                    requiredMetadataTypes: [],
                },
                user,
            );
            expect(await recoveryTriggers(projectUuid)).toHaveLength(1);

            expect(await updateProject(user, projectUuid, false)).toBe(200);
            expect(await recoveryTriggers(projectUuid)).toHaveLength(0);

            expect(await updateProject(user, projectUuid, true)).toBe(200);
            expect(await recoveryTriggers(projectUuid)).toHaveLength(1);

            // saving again does not add a second one
            expect(await updateProject(user, projectUuid, true)).toBe(200);
            expect(await recoveryTriggers(projectUuid)).toHaveLength(1);
        });

        test('the trigger API does not expose project triggers', async () => {
            const { user } = await setupTestEnvironment();
            await seedRecoverTemplate(user);
            const projectUuid = await createProjectUsingPost(
                {
                    name: 'hidden_trigger',
                    description: 'desc',
                    requiredMetadataTypes: [],
                },
                user,
            );
            const [trigger] = await recoveryTriggers(projectUuid);

            const read = await fetch(
                `${DEFAULT_URL}/triggers/${trigger.uuid}`,
                {
                    headers: getAuthHeaders(user),
                },
            );
            expect(read.status).toBe(404);

            // the creator of the trigger cannot delete it behind the setting
            const remove = await fetch(
                `${DEFAULT_URL}/triggers/${trigger.uuid}`,
                { method: 'DELETE', headers: getAuthHeaders(user) },
            );
            expect(remove.status).toBe(403);
            expect(await recoveryTriggers(projectUuid)).toHaveLength(1);
        });
    });

    describe('ingestion', () => {
        test('a corrupted MCAP upload starts the recovery', async () => {
            const { user } = await setupTestEnvironment();
            await seedRecoverTemplate(user);
            const projectUuid = await createProjectUsingPost(
                {
                    name: 'auto_recovery',
                    description: 'desc',
                    requiredMetadataTypes: [],
                },
                user,
            );
            const missionUuid = await createMissionUsingPost(
                {
                    name: 'auto_recovery_mission',
                    projectUUID: projectUuid,
                    metadata: {},
                    ignoreMissingMetadata: true,
                },
                user,
            );
            await createMockWorker('auto-recovery-worker');

            // anything but the MCAP magic bytes
            fs.writeFileSync(
                './tests/fixtures/corrupted.mcap',
                'this is not an mcap file'.repeat(64),
            );
            await uploadFile(user, 'corrupted.mcap', missionUuid);

            let events: FileEventEntity[] = [];
            for (
                let attempt = 0;
                attempt < 60 && events.length === 0;
                attempt++
            ) {
                await new Promise((resolve) => setTimeout(resolve, 500));
                events = await database.getRepository(FileEventEntity).find({
                    where: {
                        filenameSnapshot: 'corrupted.mcap',
                        type: FileEventType.RECOVERY_TRIGGERED,
                    },
                    relations: { action: true },
                });
            }
            expect(events).toHaveLength(1);
            expect(events[0]?.details).toMatchObject({
                triggeredBy: 'AUTOMATIC',
            });

            const file = await database
                .getRepository(FileEntity)
                .findOneByOrFail({ filename: 'corrupted.mcap' });
            expect(file.state).toBe(FileState.CORRUPTED);
            // the raw recording outlives the version retention
            expect(file.activeVersion?.keepForever).toBe(true);
            const action = await database
                .getRepository(ActionEntity)
                .findOneOrFail({
                    where: { uuid: events[0]?.action?.uuid ?? '' },
                    relations: { template: true },
                });
            expect(action.fileUuid).toBe(file.uuid);
            expect(action.template?.uuid).toBe(RECOVER_MCAP_TEMPLATE_UUID);
        }, 60_000);
    });

    describe('POST /files/:uuid/recover', () => {
        test('refuses files that are not corrupted MCAP files', async () => {
            const { user, missionUuid } = await setupTestEnvironment();
            await seedRecoverTemplate(user);

            const healthy = await createFile(
                missionUuid,
                user,
                'healthy.mcap',
                FileState.OK,
            );
            expect(await recoverStatus(user, healthy.uuid)).toBe(400);
            expect(await isKeptForever(healthy.uuid)).toBe(false);

            const bag = await createFile(
                missionUuid,
                user,
                'broken.bag',
                FileState.CORRUPTED,
                FileType.BAG,
            );
            expect(await recoverStatus(user, bag.uuid)).toBe(400);
        });

        test('says so when the deployment has no recovery template', async () => {
            const { user, missionUuid } = await setupTestEnvironment();
            const file = await createFile(
                missionUuid,
                user,
                'broken.mcap',
                FileState.CORRUPTED,
            );
            const response = await recover(user, file.uuid);
            expect(response.status).toBe(400);
            const body = (await response.json()) as { message: string };
            expect(body.message).toContain(RECOVER_MCAP_TEMPLATE_NAME);
        });

        test('starts the recovery action for the file', async () => {
            const { user, missionUuid } = await setupTestEnvironment();
            await seedRecoverTemplate(user);
            const file = await createFile(
                missionUuid,
                user,
                'broken.mcap',
                FileState.CORRUPTED,
            );
            // without a worker the dispatch answers 409
            await createMockWorker('recover-mcap-worker');

            const response = await recover(user, file.uuid);
            expect(response.status).toBe(201);
            const { actionUUID } = (await response.json()) as {
                actionUUID: string;
            };

            const action = await database
                .getRepository(ActionEntity)
                .findOneOrFail({
                    where: { uuid: actionUUID },
                    relations: { template: true, mission: true },
                });
            expect(action.fileUuid).toBe(file.uuid);
            expect(action.template?.uuid).toBe(RECOVER_MCAP_TEMPLATE_UUID);
            expect(action.mission?.uuid).toBe(missionUuid);
            // the corrupted version is kept when the recovery replaces it
            expect(await isKeptForever(file.uuid)).toBe(true);

            const events = await database.getRepository(FileEventEntity).find({
                where: {
                    file: { uuid: file.uuid },
                    type: FileEventType.RECOVERY_TRIGGERED,
                },
            });
            expect(events).toHaveLength(1);
        });
    });

    describe('POST /actions with a file', () => {
        test('refuses a file of another mission', async () => {
            const { user, projectUuid, missionUuid } =
                await setupTestEnvironment();
            await seedRecoverTemplate(user);
            const otherMission = await createMissionUsingPost(
                {
                    name: 'other_mission',
                    projectUUID: projectUuid,
                    metadata: {},
                    ignoreMissingMetadata: true,
                },
                user,
            );
            const file = await createFile(
                otherMission,
                user,
                'elsewhere.mcap',
                FileState.CORRUPTED,
            );

            const response = await fetch(`${DEFAULT_URL}/actions`, {
                method: 'POST',
                headers: {
                    ...getAuthHeaders(user),
                    // eslint-disable-next-line @typescript-eslint/naming-convention
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    missionUUID: missionUuid,
                    templateUUID: RECOVER_MCAP_TEMPLATE_UUID,
                    fileUUID: file.uuid,
                }),
            });
            expect(response.status).toBe(400);
            expect(await database.getRepository(ActionEntity).count()).toBe(0);
        });
    });

    describe('GET /missions with a mission API key', () => {
        test('accepts the backwards-compatible project filter', async () => {
            const { user, projectUuid, missionUuid } =
                await setupTestEnvironment();
            const apiKey = await createActionApiKey({
                missionUuid,
                userUuid: user.uuid,
                rights: AccessGroupRights.READ,
            });

            const response = await fetch(
                `${DEFAULT_URL}/missions?uuid=${projectUuid}`,
                {
                    headers: {
                        // eslint-disable-next-line @typescript-eslint/naming-convention
                        'x-api-key': apiKey.apikey,
                        // eslint-disable-next-line @typescript-eslint/naming-convention
                        'kleinkram-client-version': appVersion,
                    },
                },
            );
            expect(response.status).toBe(200);
            const body = (await response.json()) as {
                data: { uuid: string }[];
            };
            expect(body.data.map((mission) => mission.uuid)).toEqual([
                missionUuid,
            ]);
        });
    });
});
