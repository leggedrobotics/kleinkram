import {
    FileCopyJobs,
    QueueName,
    TypedJob,
} from '@kleinkram/backend-common/queues/contracts';
import {
    assertJobPayload,
    FILE_COPY_JOB_PAYLOADS,
} from '@kleinkram/backend-common/queues/payload-checks';
import {
    FILE_COPY_CONCURRENCY,
    FILE_COPY_MAX_STALLED_COUNT,
} from '@kleinkram/backend-common/services/file-copy';
import { OnWorkerEvent, Processor } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import logger from '../logger';
import { TraceJob } from '../tracing';
import { LoggedWorkerHost } from '../worker-host';
import { FileCopyService } from './file-copy.service';

@Processor(QueueName.FILE_COPIES, {
    concurrency: FILE_COPY_CONCURRENCY,
    maxStalledCount: FILE_COPY_MAX_STALLED_COUNT,
})
@Injectable()
export class FileCopyProcessor extends LoggedWorkerHost {
    constructor(private readonly fileCopyService: FileCopyService) {
        super();
    }

    @TraceJob()
    async process(job: TypedJob<FileCopyJobs>): Promise<void> {
        assertJobPayload(job, FILE_COPY_JOB_PAYLOADS);
        const isLastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
        await this.fileCopyService.copy(job.data, isLastAttempt);
    }

    /**
     * A failed attempt is handled by the service. The exception is a job whose
     * worker died too often: BullMQ fails it without running it again.
     */
    @OnWorkerEvent('failed')
    async onFailed(
        job: TypedJob<FileCopyJobs> | undefined,
        error: Error,
    ): Promise<void> {
        if (!job) return;
        logger.error(
            `Copy of file ${job.data.sourceUuid} to ${job.data.copyUuid} failed: ${String(error)}`,
        );
        if (!error.message.startsWith('job stalled')) return;
        await this.fileCopyService
            .fail(job.data, 'The copy was interrupted too often')
            .catch((updateError: unknown) => {
                logger.error(
                    `Marking copy ${job.data.copyUuid} as failed failed: ${String(updateError)}`,
                );
            });
    }
}
