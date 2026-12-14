import { redis } from '@kleinkram/backend-common/consts';
import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import environment from '@kleinkram/backend-common/environment';
import {
    ATTACHMENT_INDEX_BACKFILL_JOB,
    attachmentIndexBackfillJobOptions,
    findFilesNeedingAttachmentIndex,
} from '@kleinkram/backend-common/services/attachment-index-backfill';
import { InjectQueue } from '@nestjs/bull';
import { Injectable, OnModuleInit } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Queue } from 'bull';
import { Redis } from 'ioredis';
import Redlock from 'redlock';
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
export class AttachmentIndexBackfillProvider implements OnModuleInit {
    private redlock!: Redlock;

    constructor(
        @InjectRepository(FileEntity)
        private readonly fileRepository: Repository<FileEntity>,
        @InjectQueue('file-queue') private readonly fileQueue: Queue,
    ) {}

    onModuleInit(): void {
        this.redlock = new Redlock([new Redis(redis)], { retryCount: 0 });
    }

    @Cron(CronExpression.EVERY_HOUR)
    async backfillAttachmentIndex(): Promise<void> {
        if (!environment.ATTACHMENT_INDEX_BACKFILL) return;

        await this.redlock
            .using([`lock:attachment-index-backfill`], 10_000, async () => {
                const files = await findFilesNeedingAttachmentIndex(
                    this.fileRepository,
                    BATCH_SIZE,
                );

                for (const file of files) {
                    await this.fileQueue.add(
                        ATTACHMENT_INDEX_BACKFILL_JOB,
                        { fileUuid: file.uuid },
                        attachmentIndexBackfillJobOptions(file.uuid),
                    );
                }

                logger.debug(
                    `Scheduled ${String(files.length)} files for attachment index backfill`,
                );
            })
            .catch(() => {
                logger.debug(
                    "Couldn't acquire lock for attachment index backfill",
                );
            });
    }
}
