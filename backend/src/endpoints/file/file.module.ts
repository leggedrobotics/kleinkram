import { DownloadLinkService } from '@/services/download-link.service';
import { FileGuardService } from '@/services/file-guard.service';
import { FileLifecycleService } from '@/services/file-lifecycle.service';
import { FileQueryService } from '@/services/file-query.service';
import { FileStorageService } from '@/services/file-storage.service';
import { FileVersionService } from '@/services/file-version.service';
import { MetadataService } from '@/services/metadata.service';
import { MissionReadmeService } from '@/services/mission-readme.service';
import { MissionService } from '@/services/mission.service';
import { StorageInsightsService } from '@/services/storage-insights.service';
import { TopicService } from '@/services/topic.service';
import { AccessGroupEntity } from '@kleinkram/backend-common';
import { ActionTemplateEntity } from '@kleinkram/backend-common/entities/action/action-template.entity';
import { AccountEntity } from '@kleinkram/backend-common/entities/auth/account.entity';
import { CategoryEntity } from '@kleinkram/backend-common/entities/category/category.entity';
import { DownloadLinkEntity } from '@kleinkram/backend-common/entities/file/download-link.entity';
import { FileEventEntity } from '@kleinkram/backend-common/entities/file/file-event.entity';
import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import { IngestionJobEntity } from '@kleinkram/backend-common/entities/file/ingestion-job.entity';
import { MetadataTypeEntity } from '@kleinkram/backend-common/entities/metadata/metadata-type.entity';
import { MetadataEntity } from '@kleinkram/backend-common/entities/metadata/metadata.entity';
import { MissionEntity } from '@kleinkram/backend-common/entities/mission/mission.entity';
import { ProjectEntity } from '@kleinkram/backend-common/entities/project/project.entity';
import { TopicEntity } from '@kleinkram/backend-common/entities/topic/topic.entity';
import { ActionDispatcherModule } from '@kleinkram/backend-common/modules/action-dispatcher/action-dispatcher.module';
import { StorageModule } from '@kleinkram/backend-common/modules/storage/storage.module';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { makeCounterProvider } from '@willsoto/nestjs-prometheus';
import { FoxgloveModule } from '../integrations/foxglove.module';
import { QueueModule } from '../queue/queue.module';
import { SystemSettingsModule } from '../system/system-settings.module';
import { TriggerModule } from '../trigger/trigger.module';
import { DownloadLinkController } from './download-link.controller';
import { FileController } from './file.controller';
import { MissionReadmeController } from './mission-readme.controller';

@Module({
    imports: [
        TypeOrmModule.forFeature([
            MissionEntity,
            FileEntity,
            TopicEntity,
            IngestionJobEntity,
            ProjectEntity,
            AccountEntity,
            AccessGroupEntity,
            MetadataEntity,
            MetadataTypeEntity,
            CategoryEntity,
            FileEventEntity,
            ActionTemplateEntity,
            DownloadLinkEntity,
        ]),
        StorageModule,
        FoxgloveModule,
        QueueModule,
        TriggerModule,
        ActionDispatcherModule,
        SystemSettingsModule,
    ],
    providers: [
        FileQueryService,
        FileStorageService,
        DownloadLinkService,
        StorageInsightsService,
        FileLifecycleService,
        FileVersionService,
        MissionReadmeService,
        TopicService,
        MissionService,
        FileGuardService,
        MetadataService,
        makeCounterProvider({
            name: 'backend_storage_check_skipped_total',
            help: 'Uploads whose storage check was skipped because the storage figures could not be read',
        }),
    ],
    controllers: [
        FileController,
        MissionReadmeController,
        DownloadLinkController,
    ],
    exports: [FileQueryService, FileStorageService, FileLifecycleService],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class
export class FileModule {}
