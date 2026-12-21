import { ApiCreatedResponse, ApiOkResponse } from '@/decorators';
import { missionEntityToFlatDto } from '@/serialization';
import { MetadataService } from '@/services/metadata.service';
import { MissionService } from '@/services/mission.service';
import { SystemAuditLogService } from '@/services/system-audit-log.service';
import { QueryUUID } from '@/validation/query-decorators';
import {
    AuditLogPageQueryDto,
    CreateMission,
    DeleteMissionsDto,
    FlatMissionDto,
    MinimumMissionsDto,
    MissionDownloadEntryDto,
    MissionQueryDto,
    MissionsDto,
    SuccessResponseDto,
    SystemAuditLogDto,
    UpdateMissionMetadataDto,
    UpdateMissionMetadataRequestDto,
    UpdateMissionNameDto,
} from '@kleinkram/api-dto';
import { MAX_MISSIONS_PER_DELETE } from '@kleinkram/shared';
import { toBoolean } from '@kleinkram/validation';
import {
    Body,
    Controller,
    Delete,
    Get,
    Patch,
    Post,
    Query,
} from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { Request } from 'express';
import { ParameterUuid } from '../../validation/parameter-decorators';
import {
    CanAddMetadata,
    CanCreateInProjectByBody,
    CanDeleteMission,
    CanDeleteMissions,
    CanMoveMission,
    CanReadMission,
    CanWriteMissionByBody,
    fromParameter,
    LoggedIn,
} from '../auth/roles.decorator';

import { actionKeyOf, AddUser, AuthHeader } from '../auth/parameter-decorator';

@Controller('missions')
export class MissionController {
    constructor(
        private readonly missionService: MissionService,
        private readonly metadataService: MetadataService,
        private readonly auditLogService: SystemAuditLogService,
    ) {}

    @Post()
    @CanCreateInProjectByBody()
    @ApiCreatedResponse({
        description: 'Returns the created mission',
        type: FlatMissionDto,
    })
    async createMission(
        @Body() createMission: CreateMission,
        @AddUser() user: AuthHeader,
    ): Promise<FlatMissionDto> {
        return this.missionService.create(createMission, user);
    }

    @Patch(':uuid/name')
    @CanWriteMissionByBody(fromParameter('uuid'))
    @ApiOkResponse({
        description: 'Returns the updated mission',
        type: FlatMissionDto,
    })
    async updateMissionName(
        @ParameterUuid('uuid') missionUUID: string,
        @Body() body: UpdateMissionNameDto,
        @AddUser() user: AuthHeader,
    ): Promise<FlatMissionDto> {
        const updatedMission = await this.missionService.updateName(
            missionUUID,
            body.name,
            user.user,
        );
        return missionEntityToFlatDto(updatedMission);
    }

    @Get()
    @LoggedIn()
    @ApiOkResponse({
        description: 'Returns all missions',
        type: MissionsDto,
        resolver: (request: Request) =>
            // must stay in sync with `MissionQueryDto.minimal`, which accepts
            // the same set of boolean-ish query parameter values
            toBoolean(request.query.minimal) === true
                ? MinimumMissionsDto
                : MissionsDto,
    })
    async getMany(
        @Query() query: MissionQueryDto,
        @AddUser() user: AuthHeader,
    ): Promise<MissionsDto | MinimumMissionsDto> {
        const apiKeyMissionUuid = actionKeyOf(user)?.mission.uuid;
        return await this.missionService.findMany(
            query,
            user.user.uuid,
            apiKeyMissionUuid,
        );
    }

    @Get(':uuid')
    @CanReadMission()
    @ApiOkResponse({
        description: 'Returns the mission',
        type: FlatMissionDto,
    })
    async getMissionById(
        @ParameterUuid('uuid') uuid: string,
    ): Promise<FlatMissionDto> {
        return this.missionService.findOne(uuid);
    }

    @Get(':uuid/download')
    @CanReadMission()
    @ApiOkResponse({
        description: 'Download links for the mission files',
        type: [MissionDownloadEntryDto],
    })
    async downloadWithToken(
        @ParameterUuid('uuid') uuid: string,
    ): Promise<MissionDownloadEntryDto[]> {
        return this.missionService.download(uuid);
    }

    @Post(':uuid/move')
    @CanMoveMission()
    @ApiCreatedResponse({
        description: 'Mission moved successfully',
        type: SuccessResponseDto,
    })
    async moveMission(
        @ParameterUuid('uuid') missionUUID: string,
        @QueryUUID('projectUUID', 'Project UUID') projectUUID: string,
        @AddUser() user: AuthHeader,
    ): Promise<SuccessResponseDto> {
        await this.missionService.moveMission(
            missionUUID,
            projectUUID,
            user.user,
        );
        return { success: true };
    }

    @Delete()
    @CanDeleteMissions('missionUUIDs', MAX_MISSIONS_PER_DELETE)
    @ApiOperation({
        summary: 'Delete missions with their files',
        description: `Deletes the missions together with their files, all or none. Needs DELETE rights on every mission; lists at most ${String(MAX_MISSIONS_PER_DELETE)} missions. Answers 409 while an action runs in one of them, while their files are being changed, or if they hold a different number of files than expectedFileCount.`,
    })
    @ApiOkResponse({
        description: 'Missions deleted',
        type: SuccessResponseDto,
    })
    async deleteMissions(
        @Body() body: DeleteMissionsDto,
        @AddUser() user: AuthHeader,
    ): Promise<SuccessResponseDto> {
        await this.missionService.deleteMissionsWithFiles(
            body.missionUUIDs,
            user.user,
            { expectedFileCount: body.expectedFileCount },
        );
        return { success: true };
    }

    @Delete(':uuid')
    @CanDeleteMission()
    @ApiOkResponse({
        description: 'Mission deleted',
        type: SuccessResponseDto,
    })
    async deleteMission(
        @ParameterUuid('uuid') uuid: string,
        @AddUser() user: AuthHeader,
    ): Promise<SuccessResponseDto> {
        await this.missionService.deleteMission(uuid, user.user);
        return { success: true };
    }

    @Get(':uuid/audit-log')
    @CanWriteMissionByBody(fromParameter('uuid'))
    @ApiOperation({
        summary: "Read a mission's audit log",
        description:
            'Changes to the mission and its metadata, newest first. Needs WRITE rights on the mission. Page with `cursor`.',
    })
    @ApiOkResponse({
        description: 'One page of entries',
        type: SystemAuditLogDto,
    })
    async auditLog(
        @ParameterUuid('uuid') uuid: string,
        @Query() query: AuditLogPageQueryDto,
        @AddUser() auth: AuthHeader,
    ): Promise<SystemAuditLogDto> {
        return this.auditLogService.listScoped(
            { missionUuid: uuid },
            query,
            auth.user,
            actionKeyOf(auth),
        );
    }

    @Post(':uuid/metadata')
    @CanAddMetadata()
    @ApiOperation({
        summary: "Replace a mission's metadata",
        description:
            'Replaces the **full** metadata set of the mission: metadata ' +
            'whose type is absent from the request body (or present with an ' +
            'empty value) is removed. Send the complete set, not just the ' +
            'entries you want to change — the CLI/SDK merges a partial ' +
            "update over the mission's existing metadata before calling " +
            "this endpoint. Metadata types listed in the project's " +
            '`requiredMetadataTypes` cannot be removed; a body omitting one of them ' +
            'is rejected with 400 instead of dropping the required value.',
    })
    @ApiCreatedResponse({
        description: 'Metadata added to mission',
        type: UpdateMissionMetadataDto,
    })
    async updateMetadata(
        @ParameterUuid('uuid') uuid: string,
        @Body() body: UpdateMissionMetadataRequestDto,
        @AddUser() user: AuthHeader,
    ): Promise<UpdateMissionMetadataDto> {
        const metadata = body.metadata ?? body.tags ?? {};
        return this.metadataService.replaceMissionMetadata(
            uuid,
            metadata,
            user.user,
        );
    }
}
