import { ApiOkResponse } from '@/decorators';
import { MissionReadmeService } from '@/services/mission-readme.service';
import { ParameterUuid as ParameterUID } from '@/validation/parameter-decorators';
import { MissionReadmeDto, UpdateMissionReadmeDto } from '@kleinkram/api-dto';
import { FileSource } from '@kleinkram/shared';
import { Body, Controller, Put } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { AddUser, AuthHeader } from '../auth/parameter-decorator';
import { CanWriteMissionByBody, fromParameter } from '../auth/roles.decorator';

@Controller('missions')
export class MissionReadmeController {
    constructor(private readonly missionReadmeService: MissionReadmeService) {}

    @Put(':uuid/readme')
    @CanWriteMissionByBody(fromParameter('uuid'))
    @ApiOperation({
        summary: 'Save the README of a mission',
        description:
            'Saves the README.md of the mission as a new version of the file, ' +
            'or as a new file if the mission has none.',
    })
    @ApiOkResponse({
        description: 'Returns the file and version the README was saved as',
        type: MissionReadmeDto,
    })
    async updateMissionReadme(
        @ParameterUID('uuid') uuid: string,
        @Body() dto: UpdateMissionReadmeDto,
        @AddUser() auth: AuthHeader,
    ): Promise<MissionReadmeDto> {
        const keySource = auth.apiKey?.action
            ? FileSource.ACTION
            : FileSource.CLI;
        return this.missionReadmeService.update(
            uuid,
            dto,
            auth.user,
            auth.apiKey?.action,
            auth.apiKey ? keySource : FileSource.WEB_INTERFACE,
        );
    }
}
