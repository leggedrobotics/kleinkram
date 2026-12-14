import { ActionDiagnosticService } from '@/services/action-diagnostic.service';
import { ActionStateHistoryService } from '@/services/action-state-history.service';
import { ActionService } from '@/services/action.service';
import {
    AccessControlModule,
    AccessGroupEntity,
} from '@kleinkram/backend-common';
import { ActionDiagnosticEntity } from '@kleinkram/backend-common/entities/action/action-diagnostic.entity';
import { ActionStateTransitionEntity } from '@kleinkram/backend-common/entities/action/action-state-transition.entity';
import { ActionTemplateEntity } from '@kleinkram/backend-common/entities/action/action-template.entity';
import { ActionEntity } from '@kleinkram/backend-common/entities/action/action.entity';
import { AccountEntity } from '@kleinkram/backend-common/entities/auth/account.entity';
import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import { MetadataEntity } from '@kleinkram/backend-common/entities/metadata/metadata.entity';
import { MissionEntity } from '@kleinkram/backend-common/entities/mission/mission.entity';
import { ProjectEntity } from '@kleinkram/backend-common/entities/project/project.entity';
import { ActionDispatcherModule } from '@kleinkram/backend-common/modules/action-dispatcher/action-dispatcher.module';
import { StorageModule } from '@kleinkram/backend-common/modules/storage/storage.module';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ActionGuardService } from '../auth/action-guard.service';
import { FileModule } from '../file/file.module';
import { QueueModule } from '../queue/queue.module';
import { ActionsController } from './action.controller';

@Module({
    imports: [
        TypeOrmModule.forFeature([
            ActionEntity,
            ActionDiagnosticEntity,
            ActionStateTransitionEntity,
            ActionTemplateEntity,
            AccessGroupEntity,
            ProjectEntity,
            MissionEntity,
            AccountEntity,
            MetadataEntity,
            FileEntity,
        ]),
        QueueModule,
        StorageModule,
        StorageModule,
        ActionDispatcherModule,
        AccessControlModule,
        FileModule,
    ],
    providers: [
        ActionService,
        ActionDiagnosticService,
        ActionStateHistoryService,
        ActionGuardService,
    ],
    exports: [ActionService, ActionDiagnosticService],
    controllers: [ActionsController],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class
export class ActionModule {}
