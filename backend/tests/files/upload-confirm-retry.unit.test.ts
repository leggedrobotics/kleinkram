import { QueueService } from '@/services/queue.service';
import { TriggerService } from '@/services/trigger.service';
import { UserEntity } from '@kleinkram/backend-common';
import { findFileOfVersion } from '@kleinkram/backend-common/entities/file/file-version.helpers';
import {
    findNewestUpload,
    findUpload,
} from '@kleinkram/backend-common/entities/file/upload.helpers';
import {
    FileEventType,
    FileState,
    QueueState,
    TriggerEvent,
} from '@kleinkram/shared';
import type { JobsOptions } from 'bullmq';

jest.mock(
    '@kleinkram/backend-common/entities/file/file-version.helpers',
    () => ({ findFileOfVersion: jest.fn() }),
);
jest.mock('@kleinkram/backend-common/entities/file/upload.helpers', () => ({
    findNewestUpload: jest.fn(),
    findUpload: jest.fn(),
}));

/** Keeps a job once per id, as BullMQ does. */
const fakeQueue = () => {
    const jobs = new Map<string, unknown>();
    const add = jest.fn(
        (_name: string, data: unknown, options?: JobsOptions) => {
            const id = options?.jobId ?? `unnamed-${jobs.size.toString()}`;
            if (!jobs.has(id)) jobs.set(id, data);
            return Promise.resolve();
        },
    );
    const getJob = (id: string) =>
        Promise.resolve(
            jobs.has(id)
                ? { getState: () => Promise.resolve('waiting') }
                : undefined,
        );
    return { jobs, add, getJob };
};

/** Only the parts `confirmUpload` uses, for an upload that is sealed. */
const setup = () => {
    const upload = { uuid: 'upload', version: { uuid: 'version' } };
    jest.mocked(findUpload).mockResolvedValue(upload as never);
    jest.mocked(findNewestUpload).mockResolvedValue(upload as never);
    jest.mocked(findFileOfVersion).mockResolvedValue({
        uuid: 'file',
        filename: 'run.mcap',
        state: FileState.OK,
        activeVersion: { uuid: 'version', versionNumber: 1 },
    } as never);

    const fileQueue = fakeQueue();
    const triggerQueue = fakeQueue();
    const triggerService = Object.assign(
        Object.create(TriggerService.prototype) as object,
        { triggerQueue },
    );
    const log = jest.fn().mockResolvedValue(undefined);
    const job = { uuid: 'job', state: QueueState.AWAITING_UPLOAD };
    const service = Object.assign(
        Object.create(QueueService.prototype) as object,
        {
            fileQueue,
            triggerService,
            auditService: { log },
            fileRepository: { manager: {} },
            queueRepository: {
                findOne: () => Promise.resolve(job),
                save: () => Promise.resolve(job),
            },
            sealUpload: () => Promise.resolve(),
        },
    ) as unknown as QueueService;
    const confirm = () =>
        service.confirmUpload('upload', 'md5', { uuid: 'user' } as UserEntity);
    return { confirm, fileQueue, triggerQueue, log };
};

describe('Repeated Upload Confirm', () => {
    test('if adding the upload trigger failed, should finish the missing steps once', async () => {
        const { confirm, fileQueue, triggerQueue, log } = setup();
        triggerQueue.add.mockRejectedValueOnce(new Error('redis is gone'));

        await expect(confirm()).rejects.toThrow('redis is gone');
        await confirm();
        await confirm();

        expect([...triggerQueue.jobs.values()]).toEqual([
            { fileUuid: 'file', event: TriggerEvent.UPLOAD },
        ]);
        expect(fileQueue.jobs.size).toBe(1);
        expect(log).toHaveBeenCalledTimes(1);
        expect(log).toHaveBeenCalledWith(
            FileEventType.UPLOAD_COMPLETED,
            expect.objectContaining({ fileUuid: 'file' }),
            true,
        );
    });

    test('if queueing the ingestion failed, should not add the upload trigger twice', async () => {
        const { confirm, fileQueue, triggerQueue, log } = setup();
        fileQueue.add.mockRejectedValueOnce(new Error('redis is gone'));

        await expect(confirm()).rejects.toThrow('redis is gone');
        await confirm();

        expect(triggerQueue.jobs.size).toBe(1);
        expect(fileQueue.jobs.size).toBe(1);
        expect(log).toHaveBeenCalledTimes(1);
    });
});
