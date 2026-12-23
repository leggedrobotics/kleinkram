import { QueueName } from '@kleinkram/backend-common/queues/contracts';
import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { FileIngestionService } from './file-ingestion.service';
import { FILE_HANDLER, FileHandler } from './handlers/file-handler.interface';
import { McapHandler } from './handlers/mcap.handler';
import { GoogleDriveStrategy } from './strategies/google-drive.strategy';
import { S3Strategy } from './strategies/s3.strategy';

import { FileEventEntity } from '@kleinkram/backend-common/entities/file/file-event.entity';
import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import { IngestionJobEntity } from '@kleinkram/backend-common/entities/file/ingestion-job.entity';
import { TopicEntity } from '@kleinkram/backend-common/entities/topic/topic.entity';
import { StorageModule } from '@kleinkram/backend-common/modules/storage/storage.module';
import { AttachmentIndexBackfillProvider } from './attachment-index-backfill.provider';
import { AttachmentIndexBackfillService } from './attachment-index-backfill.service';
import { FileQueueProcessorProvider } from './file-queue-processor.provider';
import { FileRepairProcessor } from './file-repair.consumer';
import { RosBagHandler } from './handlers/bag.handler';
import { METRIC_PROVIDERS } from './handlers/file-processor.metrics';
import { McapMetadataService } from './handlers/mcap-metadata.service';
import { RosBagMetadataService } from './handlers/rosbag-metadata.service';
import { RecordingTimesBackfillProvider } from './recording-times-backfill.provider';
import { RecordingTimesBackfillService } from './recording-times-backfill.service';
import { TopicStatsBackfillProvider } from './topic-stats-backfill.provider';
import { TopicStatsBackfillService } from './topic-stats-backfill.service';

import { Db3MetadataService } from './handlers/db3-metadata.service';
import { Db3Handler } from './handlers/db3.handler';
import { LogMetadataService } from './handlers/log-metadata.service';
import { LogHandler } from './handlers/log.handler';
import { SbpMetadataService } from './handlers/sbp-metadata.service';
import { SbpHandler } from './handlers/sbp.handler';
import { TumHandler } from './handlers/tum.handler';

@Module({
    imports: [
        TypeOrmModule.forFeature([
            FileEntity,
            IngestionJobEntity,
            TopicEntity,
            FileEventEntity,
        ]),
        BullModule.registerQueue(
            { name: QueueName.FILES },
            { name: QueueName.FILE_REPAIR },
            { name: QueueName.TRIGGERS },
        ),
        StorageModule,
    ],
    providers: [
        FileQueueProcessorProvider,
        FileRepairProcessor,
        FileIngestionService,
        RecordingTimesBackfillService,
        RecordingTimesBackfillProvider,
        TopicStatsBackfillService,
        TopicStatsBackfillProvider,
        AttachmentIndexBackfillService,
        AttachmentIndexBackfillProvider,
        GoogleDriveStrategy,
        S3Strategy,

        RosBagMetadataService,
        McapMetadataService,
        Db3MetadataService,
        LogMetadataService,
        SbpMetadataService,
        McapHandler,
        RosBagHandler,
        Db3Handler,
        LogHandler,
        SbpHandler,
        TumHandler,

        ...METRIC_PROVIDERS,

        {
            provide: FILE_HANDLER,
            useFactory: (
                bag: RosBagHandler,
                mcap: McapHandler,
                db3: Db3Handler,
                log: LogHandler,
                sbp: SbpHandler,
                tum: TumHandler,
            ): FileHandler[] => [bag, mcap, db3, log, sbp, tum],
            inject: [
                McapHandler,
                RosBagHandler,
                Db3Handler,
                LogHandler,
                SbpHandler,
                TumHandler,
            ],
        },
    ],
    exports: [
        RecordingTimesBackfillProvider,
        TopicStatsBackfillProvider,
        AttachmentIndexBackfillProvider,
    ],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class
export class FileProcessorModule {}
