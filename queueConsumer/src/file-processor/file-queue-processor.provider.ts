import { KEEP_UPDATED_AT } from '@kleinkram/backend-common/entities/base-entity.entity';
import { FileVersionEntity } from '@kleinkram/backend-common/entities/file/file-version.entity';
import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import { IngestionJobEntity } from '@kleinkram/backend-common/entities/file/ingestion-job.entity';
import { IStorageBucket } from '@kleinkram/backend-common/modules/storage/types';
import {
    enqueue,
    FileJob,
    FileJobs,
    QueueName,
    TypedJob,
    TypedQueue,
    unknownJob,
} from '@kleinkram/backend-common/queues/contracts';
import { FileLocation, QueueState } from '@kleinkram/shared';
import { InjectQueue, Processor } from '@nestjs/bullmq';
import { Inject, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import logger from '../logger';
import { LoggedWorkerHost } from '../worker-host';
import { AttachmentIndexBackfillService } from './attachment-index-backfill.service';
import { FileIngestionService } from './file-ingestion.service';
import {
    driveFileType,
    normalizeDriveFilename,
    unsupportedDriveFileMessage,
} from './helper/drive-file-type';
import { RecordingTimesBackfillService } from './recording-times-backfill.service';
import { GoogleDriveStrategy } from './strategies/google-drive.strategy';
import { S3Strategy } from './strategies/s3.strategy';
import { TopicStatsBackfillService } from './topic-stats-backfill.service';

import { createHash } from 'node:crypto';
import { TraceJob } from '../tracing';

/**
 * Jobs of any kind a queue consumer runs at the same time: ingestion, hashes
 * and backfills share these slots.
 */
const FILE_QUEUE_CONCURRENCY = 9;

const DRIVE_FOLDER_MIME_TYPE = 'application/vnd.google-apps.folder';

@Processor(QueueName.FILES, { concurrency: FILE_QUEUE_CONCURRENCY })
@Injectable()
export class FileQueueProcessorProvider extends LoggedWorkerHost {
    constructor(
        @InjectRepository(IngestionJobEntity)
        private queueRepo: Repository<IngestionJobEntity>,
        @InjectRepository(FileEntity)
        private fileRepo: Repository<FileEntity>,
        @Inject('DataStorageBucket')
        private readonly dataStorage: IStorageBucket,
        private readonly fileIngestionService: FileIngestionService,
        private readonly driveStrategy: GoogleDriveStrategy,
        private readonly s3Strategy: S3Strategy,
        @InjectQueue(QueueName.FILES)
        private fileQueue: TypedQueue<FileJobs>,
        private readonly recordingTimesBackfillService: RecordingTimesBackfillService,
        private readonly topicStatsBackfillService: TopicStatsBackfillService,
        private readonly attachmentIndexBackfillService: AttachmentIndexBackfillService,
    ) {
        super();
    }

    @TraceJob()
    async process(job: TypedJob<FileJobs>): Promise<void> {
        switch (job.name) {
            case FileJob.PROCESS_DRIVE_FILE: {
                await this.processDriveFile(job.data);
                return;
            }
            case FileJob.PROCESS_S3_FILE: {
                await this.processS3File(job.data);
                return;
            }
            case FileJob.EXTRACT_HASH: {
                await this.extractHashFromS3(job.data);
                return;
            }
            case FileJob.RECORDING_TIMES_BACKFILL: {
                await this.recordingTimesBackfillService.backfillFile(
                    job.data.fileUuid,
                );
                return;
            }
            case FileJob.TOPIC_STATS_BACKFILL: {
                await this.topicStatsBackfillService.backfillFile(
                    job.data.fileUuid,
                );
                return;
            }
            case FileJob.ATTACHMENT_INDEX_BACKFILL: {
                await this.attachmentIndexBackfillService.backfillFile(
                    job.data.fileUuid,
                );
                return;
            }
            default: {
                throw unknownJob(job);
            }
        }
    }

    private async processDriveFile(job: { queueUuid: string }): Promise<void> {
        logger.debug(`Processing Drive File Job: ${job.queueUuid}`);

        const queueItem = await this.queueRepo.findOneOrFail({
            where: { uuid: job.queueUuid },
            relations: {
                mission: {
                    project: true,
                },

                creator: true,
            },
        });

        // Check if it is a folder (recursive ingestion)
        if (queueItem.location === FileLocation.DRIVE) {
            const metadata = await this.driveStrategy.getMetadata(
                queueItem.identifier,
            );

            if (metadata.mimeType === DRIVE_FOLDER_MIME_TYPE) {
                logger.debug(
                    `Found Google Drive Folder: ${queueItem.displayName}. EXPANDING...`,
                );
                await this.expandDriveFolder(queueItem);
                return;
            }

            // Without the API the name is known only once the download starts,
            // and the ingestion checks it there.
            if (
                metadata.name !== undefined &&
                driveFileType(metadata.name) === undefined
            ) {
                queueItem.displayName = normalizeDriveFilename(metadata.name);
                queueItem.state = QueueState.UNSUPPORTED_FILE_TYPE;
                queueItem.errorMessage = unsupportedDriveFileMessage(
                    metadata.name,
                );
                await this.queueRepo.save(queueItem);
                return;
            }
        }

        return this.runPipeline(queueItem);
    }

    private async processS3File(job: { queueUuid: string }): Promise<void> {
        logger.debug(`Processing S3 File Job: ${job.queueUuid}`);
        const queueItem = await this.queueRepo.findOneOrFail({
            where: { uuid: job.queueUuid },
            relations: {
                mission: {
                    project: true,
                },

                creator: true,
            },
        });
        return this.runPipeline(queueItem);
    }

    private async extractHashFromS3({
        fileUuid,
    }: {
        fileUuid: string;
    }): Promise<void> {
        logger.debug(`Extracting hash for file ${fileUuid}`);

        const file = await this.fileRepo.findOne({
            where: { uuid: fileUuid },
        });
        if (!file) {
            logger.error(`File ${fileUuid} not found for hash extraction`);
            return;
        }

        try {
            const stat = await this.dataStorage.getFileInfo(file.storageUuid);
            // ETag is often surrounded by quotes in S3, e.g. "5b3...c6"
            // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
            let hash = stat?.etag?.replaceAll('"', '');

            // Valid MD5 is 32 hex chars. S3 multipart ETag has -N suffix.
            const ismd5 = /^[\da-f]{32}$/i.test(hash ?? '');

            if (hash && ismd5) {
                logger.debug(
                    `Found MD5 hash in metadata for ${fileUuid}: ${hash}`,
                );
                // Convert Hex MD5 to Base64 to match CLI/Frontend expectation
                hash = Buffer.from(hash, 'hex').toString('base64');
            } else {
                logger.debug(
                    `Calculating hash for ${fileUuid} (ETag: ${String(hash)})`,
                );
                const stream = await this.dataStorage.getFileStream(
                    file.storageUuid,
                );
                hash = await this.calculateHash(stream);
            }

            // only the hash: an ingestion may change the rest meanwhile
            await this.fileRepo.manager.update(
                FileVersionEntity,
                { uuid: file.storageUuid },
                { hash, ...KEEP_UPDATED_AT },
            );
            logger.debug(`Updated hash for ${fileUuid}`);
        } catch (error) {
            logger.error(
                `Failed to extract hash for ${fileUuid}: ${String(error)}`,
            );
            throw error;
        }
    }

    private calculateHash(stream: NodeJS.ReadableStream): Promise<string> {
        return new Promise((resolve, reject) => {
            const hash = createHash('md5');
            // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
            stream.on('data', (data) => hash.update(data));
            stream.on('end', () => {
                resolve(hash.digest('base64'));
            });
            stream.on('error', (error) => {
                reject(
                    error instanceof Error ? error : new Error(String(error)),
                );
            });
        });
    }

    private async expandDriveFolder(parentJob: IngestionJobEntity) {
        try {
            const files = await this.driveStrategy.listFiles(
                parentJob.identifier,
            );
            logger.debug(
                `Expanding folder ${parentJob.identifier}: Found ${String(files.length)} files`,
            );

            for (const file of files) {
                // A subfolder is queued like a file and expanded in turn. A
                // file of a type Kleinkram does not store is listed as
                // unsupported and never downloaded.
                const isFolder = file.mimeType === DRIVE_FOLDER_MIME_TYPE;
                const unsupported =
                    !isFolder && driveFileType(file.name) === undefined;
                const newJob = this.queueRepo.create({
                    identifier: file.id,
                    displayName: isFolder
                        ? file.name
                        : normalizeDriveFilename(file.name),
                    state: unsupported
                        ? QueueState.UNSUPPORTED_FILE_TYPE
                        : QueueState.AWAITING_PROCESSING,
                    ...(unsupported
                        ? {
                              errorMessage: unsupportedDriveFileMessage(
                                  file.name,
                              ),
                          }
                        : {}),
                    mission: parentJob.mission,
                    creator: parentJob.creator,
                    location: parentJob.location,
                });

                const savedJob = await this.queueRepo.save(newJob);
                if (unsupported) continue;
                await enqueue(this.fileQueue, FileJob.PROCESS_DRIVE_FILE, {
                    queueUuid: savedJob.uuid,
                });
            }

            // Mark folder as completed
            parentJob.state = QueueState.COMPLETED;
            await this.queueRepo.save(parentJob);
        } catch (error) {
            logger.error(
                `Failed to expand folder ${parentJob.identifier}: ${String(error)}`,
            );
            parentJob.state = QueueState.ERROR;
            parentJob.errorMessage = String(error).slice(0, 1000);
            await this.queueRepo.save(parentJob);
        }
    }

    private async runPipeline(queueItem: IngestionJobEntity): Promise<void> {
        const strategy =
            queueItem.location === FileLocation.DRIVE
                ? this.driveStrategy
                : this.s3Strategy;

        await this.fileIngestionService.processJob(queueItem, strategy);
    }
}
