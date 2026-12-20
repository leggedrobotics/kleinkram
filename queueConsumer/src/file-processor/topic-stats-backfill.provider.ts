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
    findFilesNeedingTopicStats,
    topicStatsBackfillJobOptions,
} from '@kleinkram/backend-common/services/topic-stats-backfill';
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
 * Fills in the per-topic statistics of files ingested before they were
 * stored, or with an older {@link TOPIC_STATS_VERSION}.
 *
 * Off unless `TOPIC_STATS_BACKFILL=true`, so it can be enabled on one
 * deployment before the next.
 */
@Injectable()
export class TopicStatsBackfillProvider {
    constructor(
        @InjectRepository(FileEntity)
        private readonly fileRepository: Repository<FileEntity>,
        @InjectQueue(QueueName.FILES)
        private readonly fileQueue: TypedQueue<FileJobs>,
    ) {}

    async backfillTopicStats(): Promise<void> {
        if (!environment.TOPIC_STATS_BACKFILL) return;

        const files = await findFilesNeedingTopicStats(
            this.fileRepository,
            BATCH_SIZE,
        );

        for (const file of files) {
            await enqueue(
                this.fileQueue,
                FileJob.TOPIC_STATS_BACKFILL,
                { fileUuid: file.uuid },
                topicStatsBackfillJobOptions(file.uuid),
            );
        }

        logger.debug(
            `Scheduled ${String(files.length)} files for topic stats backfill`,
        );
    }
}
