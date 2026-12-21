import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import { IStorageBucket } from '@kleinkram/backend-common/modules/storage/types';
import {
    FileRepairJobs,
    QueueName,
    TypedJob,
} from '@kleinkram/backend-common/queues/contracts';
import {
    assertJobPayload,
    FILE_REPAIR_JOB_PAYLOADS,
} from '@kleinkram/backend-common/queues/payload-checks';
import { Processor } from '@nestjs/bullmq';
import { Inject } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import logger from '../logger';
import { TraceJob } from '../tracing';
import { LoggedWorkerHost } from '../worker-host';
import { RosBagMetadataService } from './handlers/rosbag-metadata.service';

@Processor(QueueName.FILE_REPAIR)
export class FileRepairProcessor extends LoggedWorkerHost {
    constructor(
        @InjectRepository(FileEntity)
        private readonly fileRepo: Repository<FileEntity>,
        @Inject('DataStorageBucket')
        private readonly dataStorage: IStorageBucket,
        private readonly rosBagMetadataService: RosBagMetadataService,
    ) {
        super();
    }

    @TraceJob()
    async process(job: TypedJob<FileRepairJobs>): Promise<void> {
        assertJobPayload(job, FILE_REPAIR_JOB_PAYLOADS);
        await this.handleTopicExtraction(job.data);
    }

    private async handleTopicExtraction({
        fileUuid,
        filename,
    }: {
        fileUuid: string;
        filename: string;
    }): Promise<void> {
        logger.debug(
            `[Repair] Starting topic extraction (streaming) for ${filename} (${fileUuid})`,
        );

        try {
            const fileEntity = await this.fileRepo.findOne({
                where: { uuid: fileUuid },
                relations: {
                    mission: true,
                },
            });

            if (!fileEntity) {
                logger.warn(
                    `[Repair] File entity ${fileUuid} not found, skipping.`,
                );
                return;
            }

            // Get an internal presigned URL (valid for 60 minutes)
            const presignedUrl =
                await this.dataStorage.getInternalPresignedDownloadUrl(
                    fileEntity.storageUuid,
                    60 * 60,
                );

            // Stream directly from s3
            await this.rosBagMetadataService.extractFromUrl(
                presignedUrl,
                fileEntity,
            );

            logger.debug(
                `[Repair] Successfully extracted topics for ${filename} via streaming`,
            );
        } catch (error: unknown) {
            logger.error(
                `[Repair] Failed to extract topics for ${filename}: ${String(error)}`,
            );
        }
    }
}
