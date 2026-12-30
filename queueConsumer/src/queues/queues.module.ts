import {
    actionQueueName,
    FileCopiesQueue,
    FileRepairQueue,
    FilesQueue,
    MaintenanceQueue,
    queueToken,
    TriggersQueue,
} from '@kleinkram/backend-common/queues/contracts';
import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import os from 'node:os';

/** The action queue of this queue consumer, which only its worker reads. */
export abstract class OwnActionQueue extends queueToken(
    actionQueueName(os.hostname()),
) {}

const QUEUES = [
    FilesQueue,
    FileCopiesQueue,
    FileRepairQueue,
    TriggersQueue,
    MaintenanceQueue,
    OwnActionQueue,
];

/**
 * Registers every queue of the queue consumer once. Each registration opens a
 * Redis connection of its own, so feature modules import this module instead
 * of registering a queue again, and inject a queue by its token class.
 */
@Module({
    imports: [
        BullModule.registerQueue(
            ...QUEUES.map((queue) => ({ name: queue.queueName })),
        ),
    ],
    providers: QUEUES.map((queue) => ({
        provide: queue,
        useExisting: getQueueToken(queue.queueName),
    })),
    exports: QUEUES,
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class
export class QueuesModule {}
