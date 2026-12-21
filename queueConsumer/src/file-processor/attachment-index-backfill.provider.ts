import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import environment from '@kleinkram/backend-common/environment';
import {
    enqueue,
    FileJob,
    FileJobs,
    QueueName,
    TypedQueue,
} from '@kleinkram/backend-common/queues/contracts';
import {
    attachmentIndexBackfillJobOptions,
    findFilesNeedingAttachmentIndex,
} from '@kleinkram/backend-common/services/attachment-index-backfill';
import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import logger from '../logger';

/**
 * How many files a single run hands to the queue. Every job reads the index of
 * an object in the storage backend, so the batch is kept small enough that the
 * backfill does not crowd out the ingestion of new uploads.
 */
const BATCH_SIZE = 1000;

/**
 * Indexes the attachments of MCAP files ingested before attachments were
 * indexed, or with an older `ATTACHMENT_INDEX_VERSION`.
 *
 * Off unless `ATTACHMENT_INDEX_BACKFILL=true`, so it can be enabled on one
 * deployment before the next.
 */
@Injectable()
export class AttachmentIndexBackfillProvider {
    constructor(
        @InjectRepository(FileEntity)
        private readonly fileRepository: Repository<FileEntity>,
        @InjectQueue(QueueName.FILES)
        private readonly fileQueue: TypedQueue<FileJobs>,
    ) {}

    async backfillAttachmentIndex(): Promise<void> {
        if (!environment.ATTACHMENT_INDEX_BACKFILL) return;

        const files = await findFilesNeedingAttachmentIndex(
            this.fileRepository,
            BATCH_SIZE,
        );

        for (const file of files) {
            await enqueue(
                this.fileQueue,
                FileJob.ATTACHMENT_INDEX_BACKFILL,
                { fileUuid: file.uuid },
                attachmentIndexBackfillJobOptions(file.uuid),
            );
        }

        logger.debug(
            `Scheduled ${String(files.length)} files for attachment index backfill`,
        );
    }
}
