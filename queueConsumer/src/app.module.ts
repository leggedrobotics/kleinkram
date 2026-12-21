import {
    AccessControlModule,
    AccessGroupEntity,
    ApiKeyEntity,
    AuditCredentialSubscriber,
    StorageModule,
} from '@kleinkram/backend-common';
import { ActionDiagnosticEntity } from '@kleinkram/backend-common/entities/action/action-diagnostic.entity';
import { ActionRunnerEntity } from '@kleinkram/backend-common/entities/action/action-runner.entity';
import { ActionStateTransitionEntity } from '@kleinkram/backend-common/entities/action/action-state-transition.entity';
import { ActionTemplateEntity } from '@kleinkram/backend-common/entities/action/action-template.entity';
import { ActionTriggerEntity } from '@kleinkram/backend-common/entities/action/action-trigger.entity';
import { ActionEntity } from '@kleinkram/backend-common/entities/action/action.entity';
import { AccountEntity } from '@kleinkram/backend-common/entities/auth/account.entity';
import { GroupMembershipEntity } from '@kleinkram/backend-common/entities/auth/group-membership.entity';
import { MissionAccessEntity } from '@kleinkram/backend-common/entities/auth/mission-access.entity';
import { ProjectAccessEntity } from '@kleinkram/backend-common/entities/auth/project-access.entity';
import { CategoryEntity } from '@kleinkram/backend-common/entities/category/category.entity';
import { FileEventEntity } from '@kleinkram/backend-common/entities/file/file-event.entity';
import { FileVersionEntity } from '@kleinkram/backend-common/entities/file/file-version.entity';
import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import { IngestionJobEntity } from '@kleinkram/backend-common/entities/file/ingestion-job.entity';
import { McapAttachmentEntity } from '@kleinkram/backend-common/entities/file/mcap-attachment.entity';
import { UploadEntity } from '@kleinkram/backend-common/entities/file/upload.entity';
import { MetadataTypeEntity } from '@kleinkram/backend-common/entities/metadata/metadata-type.entity';
import { MetadataEntity } from '@kleinkram/backend-common/entities/metadata/metadata.entity';
import { MissionEntity } from '@kleinkram/backend-common/entities/mission/mission.entity';
import { ProjectStarEntity } from '@kleinkram/backend-common/entities/project/project-star.entity';
import { ProjectEntity } from '@kleinkram/backend-common/entities/project/project.entity';
import { TopicEntity } from '@kleinkram/backend-common/entities/topic/topic.entity';
import { UserEntity } from '@kleinkram/backend-common/entities/user/user.entity';
import { WorkerEntity } from '@kleinkram/backend-common/entities/worker/worker.entity';
import env from '@kleinkram/backend-common/environment';
import {
    QueueName,
    queueConnection,
} from '@kleinkram/backend-common/queues/contracts';
import configuration from '@kleinkram/backend-common/typeorm-config';
import { MissionAccessViewEntity } from '@kleinkram/backend-common/viewEntities/mission-access-view.entity';
import { ProjectAccessViewEntity } from '@kleinkram/backend-common/viewEntities/project-access-view.entity';
import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { TypeOrmModule } from '@nestjs/typeorm';
import * as pg from 'pg';
import { AccessGroupExpiryProvider } from './accessGroupExpiry/access-group-expiry.provider';
import { ActionsModule } from './actions/actions.module';
import { FileCopyModule } from './file-copy/file-copy.module';
import { FileProcessorModule } from './file-processor/file-processor.module';
import { FileCleanupQueueProcessorProvider } from './fileCleanup/file-cleanup-queue-processor.provider';
import { MaintenanceProcessor } from './maintenance/maintenance.processor';
import { TriggerProcessorModule } from './trigger-processor/trigger-processor.module';

@Module({
    imports: [
        BullModule.forRoot(queueConnection),

        ActionsModule,
        FileCopyModule,
        FileProcessorModule,
        TriggerProcessorModule,
        BullModule.registerQueue({ name: QueueName.MAINTENANCE }),

        ConfigModule.forRoot({
            isGlobal: true,
            load: [configuration],
        }),
        TypeOrmModule.forRootAsync({
            imports: [ConfigModule],
            useFactory: (configService: ConfigService) => ({
                type: 'postgres',
                // TypeORM v1 loads its driver package through a dynamic
                // `require()` that webpack cannot resolve when the app is
                // bundled, so hand it the already bundled `pg` module.
                driver: pg,
                host: configService.getOrThrow<string>('database.host'),
                port: configService.getOrThrow<number>('database.port'),
                username: configService.getOrThrow<string>('database.username'),
                password: configService.getOrThrow<string>('database.password'),
                database: configService.getOrThrow<string>('database.database'),
                poolSize: env.DB_POOL_SIZE ?? 10,
                entities: [
                    IngestionJobEntity,
                    FileEventEntity,
                    MissionEntity,
                    FileEntity,
                    FileVersionEntity,
                    McapAttachmentEntity,
                    ProjectEntity,
                    // Not used here, but `ProjectEntity.stars` points at it:
                    // TypeORM refuses to build the metadata of a relation
                    // whose target is missing from the connection.
                    ProjectStarEntity,
                    UploadEntity,
                    TopicEntity,
                    ActionEntity,
                    ActionDiagnosticEntity,
                    ActionRunnerEntity,
                    ActionStateTransitionEntity,
                    ActionTemplateEntity,
                    ActionTriggerEntity,
                    UserEntity,
                    ApiKeyEntity,
                    AccountEntity,
                    AccessGroupEntity,
                    MetadataTypeEntity,
                    MetadataEntity,
                    ProjectAccessEntity,
                    MissionAccessEntity,
                    ProjectAccessViewEntity,
                    MissionAccessViewEntity,
                    WorkerEntity,
                    CategoryEntity,
                    GroupMembershipEntity,
                ],
                synchronize: env.DEV,
                subscribers: [AuditCredentialSubscriber],
                logging: ['warn', 'error'],
            }),
            inject: [ConfigService],
        }),
        TypeOrmModule.forFeature([
            IngestionJobEntity,
            MissionEntity,
            FileEntity,
            FileVersionEntity,
            UserEntity,
            ProjectAccessViewEntity,
            MissionAccessViewEntity,
            GroupMembershipEntity,
        ]),
        ScheduleModule.forRoot(),
        StorageModule,
        AccessControlModule,
    ],
    providers: [
        AccessGroupExpiryProvider,
        FileCleanupQueueProcessorProvider,
        MaintenanceProcessor,
    ],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class
export class AppModule {}
