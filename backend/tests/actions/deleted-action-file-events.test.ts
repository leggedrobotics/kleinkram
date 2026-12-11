import { FileEventsDto } from '@kleinkram/api-dto/types/file/file-event.dto';
import { SystemAuditLogDto } from '@kleinkram/api-dto/types/system-audit-log.dto';
import {
    ActionEntity,
    FileEntity,
    FileEventEntity,
    MissionEntity,
} from '@kleinkram/backend-common';
import {
    buildFile,
    insertFile,
} from '@kleinkram/backend-common/entities/file/file-version.helpers';
import {
    AccessGroupRights,
    ActionState,
    FileEventType,
    FileState,
    FileType,
} from '@kleinkram/shared';
import { DEFAULT_URL } from '../auth/utilities';
import { createActionUsingPost, getAuthHeaders } from '../utils/api-calls';
import { database } from '../utils/database-utilities';
import {
    createMockWorker,
    setupDatabaseHooks,
    setupTestEnvironment,
} from '../utils/test-helpers';

describe('File events of deleted action runs', () => {
    setupDatabaseHooks();

    test('should keep the file events of an action run after the run is deleted', async () => {
        const { user, missionUuid } = await setupTestEnvironment(
            'test-deleted-action-events@kleinkram.io',
            'Deleted Action Events User',
        );
        const templateUuid = await createActionUsingPost(
            {
                name: 'Deleted-Run-Action',
                description: 'desc',
                accessRights: AccessGroupRights.WRITE,
                dockerImage: 'hello-world',
                maxRuntime: 10,
                cpuCores: 1,
                cpuMemory: 2,
                gpuMemory: 0,
            },
            user,
        );
        await createMockWorker('test-worker-deleted-action-events');

        const submitResponse = await fetch(`${DEFAULT_URL}/actions`, {
            method: 'POST',
            headers: {
                // eslint-disable-next-line @typescript-eslint/naming-convention
                'Content-Type': 'application/json',
                ...getAuthHeaders(user),
            },
            body: JSON.stringify({
                missionUUID: missionUuid,
                templateUUID: templateUuid,
            }),
        });
        expect(submitResponse.status).toBe(201);
        const { actionUUID: actionUuid } = (await submitResponse.json()) as {
            actionUUID: string;
        };
        await database
            .getRepository(ActionEntity)
            .update({ uuid: actionUuid }, { state: ActionState.CANCELED });

        const mission = await database
            .getRepository(MissionEntity)
            .findOneByOrFail({ uuid: missionUuid });
        const file = await insertFile(
            database.getRepository(FileEntity).manager,
            buildFile({
                filename: 'recovered.mcap',
                mission,
                creator: user,
                type: FileType.MCAP,
                size: 123,
                date: new Date(),
                state: FileState.OK,
            }),
        );
        // The run without its template, as most writers pass it: the name is
        // only taken when the run is deleted.
        const eventRepo = database.getRepository(FileEventEntity);
        const event = await eventRepo.save(
            eventRepo.create({
                type: FileEventType.UPLOAD_COMPLETED,
                file,
                mission,
                actor: user,
                action: { uuid: actionUuid } as ActionEntity,
                filenameSnapshot: file.filename,
                details: {},
            }),
        );

        const deleteResponse = await fetch(
            `${DEFAULT_URL}/actions/${actionUuid}`,
            { method: 'DELETE', headers: getAuthHeaders(user) },
        );
        expect(deleteResponse.status).toBeLessThan(300);

        const stored = await eventRepo.findOneOrFail({
            where: { uuid: event.uuid },
            relations: { action: true },
        });
        expect(stored.action).toBeNull();
        expect(stored.actionName).toBe('Deleted-Run-Action');
        expect(stored.missionName).toBe('test_mission');

        const eventsResponse = await fetch(
            `${DEFAULT_URL}/files/${file.uuid}/events`,
            { headers: getAuthHeaders(user) },
        );
        expect(eventsResponse.status).toBe(200);
        const events = (await eventsResponse.json()) as FileEventsDto;
        expect(
            events.data.find(({ uuid }) => uuid === event.uuid)?.action,
        ).toEqual({ uuid: null, name: 'Deleted-Run-Action' });

        const logResponse = await fetch(
            `${DEFAULT_URL}/system/audit-log?area=file`,
            { headers: getAuthHeaders(user) },
        );
        expect(logResponse.status).toBe(200);
        const log = (await logResponse.json()) as SystemAuditLogDto;
        expect(
            log.data.find(({ uuid }) => uuid === event.uuid)?.action,
        ).toEqual({ uuid: null, name: 'Deleted-Run-Action' });
    }, 30_000);
});
