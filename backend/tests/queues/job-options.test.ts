import {
    enqueue,
    queueConnection,
    TriggerJob,
    TriggerJobs,
    TypedQueue,
} from '@kleinkram/backend-common/queues/contracts';
import { fileCopyTriggerJobId } from '@kleinkram/backend-common/queues/job-ids';
import { fileCopyTriggerJobOptions } from '@kleinkram/backend-common/queues/job-options';
import { TriggerEvent } from '@kleinkram/shared';
import { Queue, Worker } from 'bullmq';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';

describe('Trigger job deduplication', () => {
    let triggerQueue: TypedQueue<TriggerJobs>;
    let worker: Worker;

    beforeEach(async () => {
        // A queue of its own, so no queue consumer takes the jobs.
        const name = `test-triggers-${randomUUID()}`;
        triggerQueue = new Queue(
            name,
            queueConnection,
        ) as TypedQueue<TriggerJobs>;
        worker = new Worker(name, () => Promise.resolve(), queueConnection);
        await triggerQueue.waitUntilReady();
        await worker.waitUntilReady();
    });

    afterEach(async () => {
        await worker.close();
        await triggerQueue.obliterate({ force: true });
        await triggerQueue.close();
    });

    const keepOneCompleted = { removeOnComplete: { count: 1 } };

    const addCopyTrigger = (copyUuid: string) =>
        enqueue(
            triggerQueue,
            TriggerJob.FILE_EVENT,
            { fileUuid: copyUuid, event: TriggerEvent.UPLOAD },
            { ...fileCopyTriggerJobOptions(copyUuid), ...keepOneCompleted },
        );

    it('if retention removed the upload trigger of a copy, should not add it again', async () => {
        const copyUuid = randomUUID();
        let completed = once(worker, 'completed');
        await addCopyTrigger(copyUuid);
        await completed;

        // the next finished job trims the completed set to one
        completed = once(worker, 'completed');
        await enqueue(
            triggerQueue,
            TriggerJob.FILE_EVENT,
            { fileUuid: randomUUID(), event: TriggerEvent.UPLOAD },
            keepOneCompleted,
        );
        await completed;
        expect(
            await triggerQueue.getJob(fileCopyTriggerJobId(copyUuid)),
        ).toBeUndefined();

        await worker.close();
        await addCopyTrigger(copyUuid);

        expect(await triggerQueue.getWaitingCount()).toBe(0);
    });
});
