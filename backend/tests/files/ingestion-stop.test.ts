import { QueueService } from '@/services/queue.service';
import {
    enqueue,
    FileJob,
    FileJobs,
    queueConnection,
    TypedQueue,
} from '@kleinkram/backend-common/queues/contracts';
import { ingestionJobId } from '@kleinkram/backend-common/queues/job-ids';
import { QueueState } from '@kleinkram/shared';
import { ConflictException } from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';

/** The parts of `QueueService` that stop and replace an ingestion job. */
interface StopService {
    stopJob: (queueUuid: string) => Promise<void>;
    isIngestionQueued: (queueUuid: string) => Promise<boolean>;
}

describe('Stopping an ingestion', () => {
    let fileQueue: TypedQueue<FileJobs>;
    let worker: Worker;
    let finished: EventTarget;
    let entry: { uuid: string; state: QueueState };
    let save: jest.Mock;
    let service: StopService;

    beforeEach(async () => {
        // A queue of its own, so no queue consumer takes the job.
        const name = `test-files-${randomUUID()}`;
        fileQueue = new Queue(name, queueConnection) as TypedQueue<FileJobs>;
        finished = new EventTarget();
        worker = new Worker(
            name,
            async () => {
                await once(finished, 'finish');
            },
            queueConnection,
        );
        // The worker of a stopped job reports that it lost the job.
        worker.on('error', jest.fn());

        entry = { uuid: randomUUID(), state: QueueState.PROCESSING };
        save = jest.fn((saved: unknown) => Promise.resolve(saved));
        service = Object.assign(
            Object.create(QueueService.prototype) as object,
            {
                fileQueue,
                queueRepository: {
                    findOneOrFail: () => Promise.resolve(entry),
                    save,
                },
            },
        ) as unknown as StopService;

        await fileQueue.waitUntilReady();
        await worker.waitUntilReady();
    });

    afterEach(async () => {
        finished.dispatchEvent(new Event('finish'));
        await worker.close();
        await fileQueue.obliterate({ force: true });
        await fileQueue.close();
    });

    const startIngestion = async () => {
        const active = once(worker, 'active');
        await enqueue(
            fileQueue,
            FileJob.PROCESS_S3_FILE,
            { queueUuid: entry.uuid },
            { jobId: ingestionJobId(entry.uuid) },
        );
        await active;
    };

    it('should fail the running job and mark the entry as ERROR', async () => {
        await startIngestion();

        await service.stopJob(entry.uuid);

        const job = await fileQueue.getJob(ingestionJobId(entry.uuid));
        expect(await job?.getState()).toBe('failed');
        expect(save).toHaveBeenCalledWith(
            expect.objectContaining({ state: QueueState.ERROR }),
        );
    });

    it('if the worker of a stopped job is still running, should ask to confirm again later', async () => {
        await startIngestion();
        await service.stopJob(entry.uuid);

        await expect(service.isIngestionQueued(entry.uuid)).rejects.toThrow(
            ConflictException,
        );
    });

    it('if the worker of a stopped job is done, should remove the job so it can be queued again', async () => {
        await startIngestion();
        await service.stopJob(entry.uuid);
        const done = once(worker, 'error');
        finished.dispatchEvent(new Event('finish'));
        await done;

        await expect(service.isIngestionQueued(entry.uuid)).resolves.toBe(
            false,
        );
        expect(await fileQueue.getJob(ingestionJobId(entry.uuid))).toBe(
            undefined,
        );
    });
});
