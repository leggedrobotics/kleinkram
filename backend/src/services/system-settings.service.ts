import { SystemSettingsDto, UpdateSystemSettingsDto } from '@kleinkram/api-dto';
import { SystemSettingEntity } from '@kleinkram/backend-common/entities/system/system-setting.entity';
import { UserEntity } from '@kleinkram/backend-common/entities/user/user.entity';
import environment from '@kleinkram/backend-common/environment';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { SystemAuditLogService } from './system-audit-log.service';

/** Values used while no admin has changed a setting. */
const DEFAULTS: Required<UpdateSystemSettingsDto> = {
    foxglovePreviewEnabled: true,
};

type SettingKey = keyof UpdateSystemSettingsDto;

@Injectable()
export class SystemSettingsService {
    constructor(
        @InjectRepository(SystemSettingEntity)
        private readonly settingRepository: Repository<SystemSettingEntity>,
        private readonly auditLogService: SystemAuditLogService,
    ) {}

    async get(): Promise<SystemSettingsDto> {
        const rows = await this.settingRepository.find();
        const settings: SystemSettingsDto = {
            foxglovePreviewEnabled: DEFAULTS.foxglovePreviewEnabled,
            dockerHubNamespace: environment.DOCKER_HUB_NAMESPACE,
        };
        for (const row of rows) {
            if (
                row.key === 'foxglovePreviewEnabled' &&
                typeof row.value === 'boolean'
            ) {
                settings.foxglovePreviewEnabled = row.value;
            }
        }
        return settings;
    }

    async update(
        changes: UpdateSystemSettingsDto,
        actor: UserEntity,
    ): Promise<SystemSettingsDto> {
        const before = await this.get();
        const entries = (Object.keys(DEFAULTS) as SettingKey[])
            .filter(
                (key) =>
                    changes[key] !== undefined && changes[key] !== before[key],
            )
            .map((key) => ({ key, value: changes[key] }));
        if (entries.length > 0) {
            await this.settingRepository.upsert(entries, ['key']);
            for (const { key, value } of entries) {
                await this.auditLogService.recordSettingChange(
                    actor,
                    key,
                    before[key],
                    value,
                );
            }
        }
        return this.get();
    }
}
