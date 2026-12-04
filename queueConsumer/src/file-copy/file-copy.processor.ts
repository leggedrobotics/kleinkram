import {
    FILE_COPY_CONCURRENCY,
    FILE_COPY_QUEUE,
    FileCopyJob,
} from '@kleinkram/backend-common/services/file-copy';
import { OnQueueFailed, Process, Processor } from '@nestjs/bull';
import { Injectable } from '@nestjs/common';
import { Job } from 'bull';
import logger from '../logger';
import { TraceJob } from '../tracing';
import { FileCopyService } from './file-copy.service';

@Processor(FILE_COPY_QUEUE)
@Injectable()
export class FileCopyProcessor {
    constructor(private readonly fileCopyService: FileCopyService) {}

    @Process({ concurrency: FILE_COPY_CONCURRENCY })
    @TraceJob()
    async copy(job: Job<FileCopyJob>): Promise<void> {
        const isLastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
        await this.fileCopyService.copy(job.data, isLastAttempt);
    }

    /**
     * A failed attempt is handled by the service. The exception is a job whose
     * worker died too often: Bull fails it without running it again.
     */
    @OnQueueFailed()
    async onFailed(job: Job<FileCopyJob> | null, error: Error): Promise<void> {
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
