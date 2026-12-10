import { ApiKeyService } from '@/services/api-key.service';
import {
    ApiKeyEntity,
    ApiKeyRequestEntity,
    MissionEntity,
    ProjectEntity,
} from '@kleinkram/backend-common';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { FileModule } from '../file/file.module';
import { SystemSettingsModule } from '../system/system-settings.module';
import { ApiKeyController } from './api-key.controller';

@Module({
    imports: [
        TypeOrmModule.forFeature([
            ApiKeyEntity,
            ApiKeyRequestEntity,
            ProjectEntity,
            MissionEntity,
        ]),
        FileModule,
        SystemSettingsModule,
    ],
    controllers: [ApiKeyController],
    providers: [ApiKeyService],
    exports: [ApiKeyService],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class
export class ApiKeyModule {}
