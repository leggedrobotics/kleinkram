import { SystemAuditLogService } from '@/services/system-audit-log.service';
import { SystemSettingsService } from '@/services/system-settings.service';
import { SystemEventEntity } from '@kleinkram/backend-common/entities/system/system-event.entity';
import { SystemSettingEntity } from '@kleinkram/backend-common/entities/system/system-setting.entity';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SystemAdminController } from './system-admin.controller';
import { SystemSettingsController } from './system-settings.controller';

@Module({
    imports: [
        TypeOrmModule.forFeature([SystemSettingEntity, SystemEventEntity]),
    ],
    controllers: [SystemSettingsController, SystemAdminController],
    providers: [SystemSettingsService, SystemAuditLogService],
    exports: [SystemSettingsService, SystemAuditLogService],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class
export class SystemSettingsModule {}
