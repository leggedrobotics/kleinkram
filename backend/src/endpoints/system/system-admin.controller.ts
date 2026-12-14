import { ApiOkResponse } from '@/decorators';
import { SystemAuditLogService } from '@/services/system-audit-log.service';
import {
    AccessConfigDto,
    SystemAuditLogDto,
    SystemAuditLogQueryDto,
} from '@kleinkram/api-dto';
import { externalUsersAllowed } from '@kleinkram/backend-common/access-config';
import environment from '@kleinkram/backend-common/environment';
import { AccessGroupConfig } from '@kleinkram/shared';
import { Controller, Get, Query } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiOperation } from '@nestjs/swagger';
import { AdminOnly } from '../auth/roles.decorator';

@Controller('system')
export class SystemAdminController {
    constructor(
        private readonly auditLogService: SystemAuditLogService,
        private readonly configService: ConfigService,
    ) {}

    @Get('audit-log')
    @AdminOnly()
    @ApiOperation({
        summary: 'Read the instance-wide audit log',
        description:
            'File, access-group and system events of the whole instance in one stream, newest first. Page with `cursor`; poll with `newerThan`.',
    })
    @ApiOkResponse({
        description: 'One page of entries',
        type: SystemAuditLogDto,
    })
    async auditLog(
        @Query() query: SystemAuditLogQueryDto,
    ): Promise<SystemAuditLogDto> {
        return this.auditLogService.list(query);
    }

    @Get('access-config')
    @AdminOnly()
    @ApiOperation({
        summary: 'Read the access group config',
        description:
            'The access_config.json the API read when it started. It can only be changed in the file, followed by a restart.',
    })
    @ApiOkResponse({ description: 'The config in use', type: AccessConfigDto })
    accessConfig(): AccessConfigDto {
        const config =
            this.configService.getOrThrow<AccessGroupConfig>('accessConfig');
        return {
            path: environment.ACCESS_CONFIG_PATH ?? '',
            allowExternalUsers: externalUsersAllowed(config),
            domains: config.emails.map((entry) => ({
                domain: entry.email,
                groupUuids: entry.access_groups,
                googleHostedDomain: entry.google_hosted_domain,
            })),
            groups: config.access_groups.map((group) => ({
                uuid: group.uuid,
                name: group.name,
                rights: group.rights,
            })),
            json: JSON.stringify(config, null, 4),
        };
    }
}
