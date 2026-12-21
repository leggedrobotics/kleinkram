import { OnWorkerEvent, WorkerHost } from '@nestjs/bullmq';
import logger from './logger';

/**
 * Sends the errors of the worker itself, such as a lost Redis connection or
 * a job lock that could not be renewed, to the logger.
 */
export abstract class LoggedWorkerHost extends WorkerHost {
    @OnWorkerEvent('error')
    onWorkerError(error: Error): void {
        logger.error(`Queue worker error: ${String(error)}`);
    }
}
