import { Inject, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as fs from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import path from 'node:path';
import { Repository } from 'typeorm';

import {
    buildFile,
    insertFile,
    MissionDeletedError,
    saveVersionContent,
    viewVersion,
} from '@kleinkram/backend-common/entities/file/file-version.helpers';
import {
    reserveVersion,
    settleVersion,
} from '@kleinkram/backend-common/entities/file/file-version.transitions';
import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import { IngestionJobEntity } from '@kleinkram/backend-common/entities/file/ingestion-job.entity';
import {
    FileEventType,
    FileOrigin,
    FileState,
    FileType,
    QueueState,
} from '@kleinkram/shared';
import logger from '../../logger';

import { FileEventEntity } from '@kleinkram/backend-common/entities/file/file-event.entity';
import { IStorageBucket } from '@kleinkram/backend-common/modules/storage/types';
import { TOPIC_STATS_VERSION } from '@kleinkram/backend-common/services/topic-stats-backfill';
import { calculateFileHash } from '../helper/hash-helper';
import { toStateComment } from '../helper/state-comment';
import { FileHandler, FileProcessingContext } from './file-handler.interface';
import { McapMetadataService } from './mcap-metadata.service';
import { RosBagConverter } from './rosbag-converter';
import { RosBagMetadataService } from './rosbag-metadata.service';

@Injectable()
export class RosBagHandler implements FileHandler {
    constructor(
        @InjectRepository(FileEntity) private fileRepo: Repository<FileEntity>,
        @InjectRepository(IngestionJobEntity)
        private jobRepo: Repository<IngestionJobEntity>,
        @InjectRepository(FileEventEntity)
        private fileEventRepo: Repository<FileEventEntity>,
        @Inject('DataStorageBucket')
        private readonly dataStorage: IStorageBucket,
        private readonly mcapMetadataService: McapMetadataService,
        private readonly rosBagMetadataService: RosBagMetadataService,
    ) {}

    canHandle(filename: string): boolean {
        return filename.endsWith('.bag');
    }

    async process(context: FileProcessingContext): Promise<void> {
        const { primaryFile, filePath, workDirectory, queueItem } = context;
        const job = queueItem;
        const autoConvert = job.mission?.project?.autoConvert === true;

        logger.debug(
            `Starting ROS Bag pipeline for ${primaryFile.filename} (AutoConvert: ${String(autoConvert)})`,
        );

        // Update state to indicate we are working
        job.state = QueueState.CONVERTING_AND_EXTRACTING_TOPICS;
        await this.jobRepo.save(job);

        if (autoConvert) {
            try {
                // --- Path A: Convert to MCAP, then extract from MCAP ---
                const mcapFilename = primaryFile.filename.replace(
                    '.bag',
                    '.mcap',
                );
                // The file name is user-controlled (Drive allows separators),
                // so keep the output inside the workspace.
                const mcapOutputPath = path.join(
                    workDirectory,
                    path.basename(mcapFilename),
                );

                await RosBagConverter.convert(filePath, mcapOutputPath);

                if (!fs.existsSync(mcapOutputPath)) {
                    throw new Error('Conversion output file missing');
                }

                await this.handleAutoConvert(
                    primaryFile,
                    job,
                    mcapOutputPath,
                    mcapFilename,
                );
            } catch (error: unknown) {
                if (error instanceof MissionDeletedError) throw error;
                logger.error(`RosBag Conversion failed: ${String(error)}`);
                primaryFile.state = FileState.CONVERSION_ERROR;
                primaryFile.stateComment = toStateComment(
                    'Failed to convert the bag to MCAP',
                    error,
                );
                await saveVersionContent(this.fileRepo.manager, primaryFile);
                throw error;
            }
        } else {
            try {
                // --- Path B: Extraction Only (Stream directly from Bag) ---
                await this.handleExtractionOnly(primaryFile, filePath);
            } catch (error: unknown) {
                logger.error(`RosBag Extraction failed: ${String(error)}`);
                primaryFile.state = FileState.CORRUPTED;
                primaryFile.stateComment = toStateComment(
                    'Failed to read the bag file',
                    error,
                );
                await saveVersionContent(this.fileRepo.manager, primaryFile);
                throw error;
            }
        }
    }

    /**
     * Case 1: AutoConvert is DISABLED.
     * We extract topics directly from the original BAG file using streaming.
     */
    private async handleExtractionOnly(
        primaryFile: FileEntity,
        bagPath: string,
    ): Promise<void> {
        logger.debug(
            `Extracting topics directly from Bag file: ${primaryFile.filename}`,
        );

        // Use the new service to read directly from the .bag file
        await this.rosBagMetadataService.extractFromLocalFile(
            bagPath,
            primaryFile,
        );
    }

    /**
     * The file the conversion is stored as. Converting a new version of a bag
     * adds a version to the MCAP of the previous one.
     */
    private async reserveConvertedFile(
        primaryFile: FileEntity,
        job: IngestionJobEntity,
        filename: string,
    ): Promise<FileEntity> {
        const manager = this.fileRepo.manager;
        const existing =
            primaryFile.activeVersion?.versionNumber === 1
                ? null
                : await this.fileRepo.findOne({
                      where: {
                          filename,
                          parent: { uuid: primaryFile.uuid },
                          ...(job.mission
                              ? { mission: { uuid: job.mission.uuid } }
                              : {}),
                      },
                      relations: { mission: true },
                  });
        if (existing) {
            return viewVersion(
                existing,
                await reserveVersion(manager, existing.uuid, {
                    type: FileType.MCAP,
                    author: job.creator,
                    origin: FileOrigin.CONVERTED,
                    state: FileState.CONVERTING,
                }),
            );
        }
        return insertFile(
            manager,
            buildFile({
                ...(job.mission ? { mission: job.mission } : {}),
                filename,
                ...(job.creator ? { creator: job.creator } : {}),
                parent: primaryFile,
                date: new Date(),
                size: 0,
                type: FileType.MCAP,
                state: FileState.CONVERTING,
                origin: FileOrigin.CONVERTED,
            }),
        );
    }

    private async handleAutoConvert(
        primaryFile: FileEntity,
        job: IngestionJobEntity,
        mcapPath: string,
        mcapFilename: string,
    ): Promise<void> {
        const savedMcapEntity = await this.reserveConvertedFile(
            primaryFile,
            job,
            mcapFilename,
        );

        try {
            // Extract from the generated MCAP
            await this.mcapMetadataService.extractFromLocalFile(
                mcapPath,
                savedMcapEntity,
            );

            savedMcapEntity.hash = await calculateFileHash(mcapPath);
            await saveVersionContent(this.fileRepo.manager, savedMcapEntity);

            job.state = QueueState.UPLOADING;
            await this.jobRepo.save(job);

            await this.dataStorage.uploadFile(
                savedMcapEntity.storageUuid,
                mcapPath,
            );

            // Add Tags logic...
            await this.dataStorage
                .addTags(savedMcapEntity.storageUuid, {
                    missionUuid: job.mission?.uuid ?? '',
                    projectUuid: job.mission?.project?.uuid ?? '',
                    filename: mcapFilename,
                })
                .catch((error: unknown) =>
                    logger.warn(`Tagging failed: ${String(error)}`),
                );

            await settleVersion(
                this.fileRepo.manager,
                savedMcapEntity.storageUuid,
            );

            // Update Primary Bag File (inherit the recording window from the
            // conversion result, the messages are the same in both files)
            primaryFile.date = savedMcapEntity.date;
            primaryFile.recordingStartDate = savedMcapEntity.recordingStartDate;
            primaryFile.recordingEndDate = savedMcapEntity.recordingEndDate;
            primaryFile.recordingDurationSeconds =
                savedMcapEntity.recordingDurationSeconds;
            // The topics, and their statistics, live on the converted MCAP.
            primaryFile.topicStatsVersion = TOPIC_STATS_VERSION;
            primaryFile.state = FileState.OK;
            primaryFile.stateComment = null;
            await saveVersionContent(this.fileRepo.manager, primaryFile);

            // Cleanup local converted file
            await fsPromises.unlink(mcapPath);

            // Save Events
            await this.fileEventRepo.save(
                this.fileEventRepo.create({
                    file: primaryFile,
                    ...(job.mission ? { mission: job.mission } : {}),
                    type: FileEventType.FILE_CONVERTED,
                    filenameSnapshot: primaryFile.filename,
                    details: {
                        generatedFileUuid: savedMcapEntity.uuid,
                        generatedFilename: savedMcapEntity.filename,
                    },
                }),
            );

            await this.fileEventRepo.save(
                this.fileEventRepo.create({
                    file: savedMcapEntity,
                    ...(job.mission ? { mission: job.mission } : {}),
                    type: FileEventType.FILE_CONVERTED_FROM,
                    filenameSnapshot: savedMcapEntity.filename,
                    details: {
                        sourceFileUuid: primaryFile.uuid,
                        sourceFilename: primaryFile.filename,
                    },
                }),
            );
        } catch (error: unknown) {
            savedMcapEntity.state = FileState.CONVERSION_ERROR;
            savedMcapEntity.stateComment = toStateComment(
                'Failed to store the converted MCAP file',
                error,
            );
            await saveVersionContent(this.fileRepo.manager, savedMcapEntity);
            await settleVersion(
                this.fileRepo.manager,
                savedMcapEntity.storageUuid,
            );

            // Ensure cleanup on failure
            if (fs.existsSync(mcapPath)) {
                await fsPromises.unlink(mcapPath).catch(() => ({}));
            }

            throw error;
        }
    }
}
