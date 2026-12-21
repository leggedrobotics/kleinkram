import {
    AccessControlModule,
    ActionEntity,
    ActionTemplateEntity,
    ActionTriggerEntity,
    FileEntity,
    FileEventEntity,
    MissionEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import { ActionDispatcherModule } from '@kleinkram/backend-common/modules/action-dispatcher/action-dispatcher.module';
import { QueueName } from '@kleinkram/backend-common/queues/contracts';
import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { TriggerQueueProcessorProvider } from './trigger-queue-processor.provider';

@Module({
    imports: [
        TypeOrmModule.forFeature([
            ActionTriggerEntity,
            ActionTemplateEntity,
            MissionEntity,
            UserEntity,
            FileEntity,
            FileEventEntity,
            ActionEntity,
        ]),
        BullModule.registerQueue({ name: QueueName.TRIGGERS }),
        ActionDispatcherModule,
        AccessControlModule,
    ],
    providers: [TriggerQueueProcessorProvider],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class
export class TriggerProcessorModule {}
