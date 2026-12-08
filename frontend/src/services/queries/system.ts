import type { AccessConfigDto } from '@kleinkram/api-dto/types/access-config.dto';
import type {
    SystemAuditLogDto,
    SystemAuditLogQueryDto,
} from '@kleinkram/api-dto/types/system-audit-log.dto';
import type { SystemSettingsDto } from '@kleinkram/api-dto/types/system-settings.dto';
import axios from 'src/api/axios';

export const getSystemSettings = async (): Promise<SystemSettingsDto> => {
    const response = await axios.get<SystemSettingsDto>('system/settings');
    return response.data;
};

export const getAccessConfig = async (): Promise<AccessConfigDto> => {
    const response = await axios.get<AccessConfigDto>('system/access-config');
    return response.data;
};

export const getSystemAuditLog = async (
    query: SystemAuditLogQueryDto,
): Promise<SystemAuditLogDto> => {
    const response = await axios.get<SystemAuditLogDto>('system/audit-log', {
        params: query,
    });
    return response.data;
};
