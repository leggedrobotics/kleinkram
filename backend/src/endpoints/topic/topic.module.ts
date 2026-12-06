import { TopicService } from '@/services/topic.service';
import { MissionEntity } from '@kleinkram/backend-common/entities/mission/mission.entity';
import { TopicEntity } from '@kleinkram/backend-common/entities/topic/topic.entity';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { TopicController } from './topic.controller';

@Module({
    imports: [TypeOrmModule.forFeature([TopicEntity, MissionEntity])],
    providers: [TopicService],
    controllers: [TopicController],
    exports: [TopicService],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class
export class TopicModule {}
