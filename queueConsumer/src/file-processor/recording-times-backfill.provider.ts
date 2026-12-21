import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import {
    enqueue,
    FileJob,
    FileJobs,
    QueueName,
    TypedQueue,
} from '@kleinkram/backend-common/queues/contracts';
import {
    findMissionsWithStaleRecordingRange,
    recomputeMissionRecordingRange,
} from '@kleinkram/backend-common/services/mission-recording-range';
import {
    findFilesMissingRecordingTimes,
    recordingTimesBackfillJobOptions,
} from '@kleinkram/backend-common/services/recording-times-backfill';
import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import logger from '../logger';

/**
 * How many files a single run hands to the queue. Every job reads the index of
 * an object in the storage backend, so the batch is kept small enough that the
 * backfill does not crowd out the ingestion of new uploads; a large backlog is
 * worked off over the following hours instead.
 */
const BATCH_SIZE = 1000;

/** Missions whose recording range one run reconciles. */
const MISSION_BATCH_SIZE = 500;

/**
 * Recovers the recording windows of files that were ingested before the
 * recording times were stored, or while the MCAP extractor still read the
 * recording start from an MCAP header field that does not exist.
 *
 * Files we cannot recover a start date for are picked up again on the next
 * run. That is a handful of unreadable objects at worst, and it means a file
 * that only becomes readable later (a restored object, say) is still fixed.
 *
 * Every run also corrects the cached recording range of missions that
 * disagrees with their files, so that a range missed by a write path or
 * broken by a change in the database by hand does not stay wrong.
 */
@Injectable()
export class RecordingTimesBackfillProvider {
    constructor(
        @InjectRepository(FileEntity)
        private readonly fileRepository: Repository<FileEntity>,
        @InjectQueue(QueueName.FILES)
        private readonly fileQueue: TypedQueue<FileJobs>,
    ) {}

    async backfillRecordingTimes(): Promise<void> {
        const files = await findFilesMissingRecordingTimes(
            this.fileRepository,
            BATCH_SIZE,
        );

        for (const file of files) {
            await enqueue(
                this.fileQueue,
                FileJob.RECORDING_TIMES_BACKFILL,
                { fileUuid: file.uuid },
                recordingTimesBackfillJobOptions(file.uuid),
            );
        }

        logger.debug(
            `Scheduled ${String(files.length)} files for recording time backfill`,
        );

        const stale = await findMissionsWithStaleRecordingRange(
            this.fileRepository.manager,
            MISSION_BATCH_SIZE,
        );
        if (stale.length > 0) {
            await recomputeMissionRecordingRange(
                this.fileRepository.manager,
                stale,
            );
            logger.info(
                `Reconciled the recording range of ${String(stale.length)} missions`,
            );
        }
    }
}
