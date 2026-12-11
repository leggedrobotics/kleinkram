import { ApiOkResponse, OutputDto } from '@/decorators';
import { MissionReadmeService } from '@/services/mission-readme.service';
import { ParameterUuid } from '@/validation/parameter-decorators';
import {
    MissionReadmeDto,
    SetMissionReadmeFileDto,
    UpdateMissionReadmeDto,
} from '@kleinkram/api-dto';
import { FileSource } from '@kleinkram/shared';
import { Body, Controller, HttpCode, Put } from '@nestjs/common';
import { ApiNoContentResponse, ApiOperation } from '@nestjs/swagger';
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
            'Saves the README of the mission as a new version of the file: ' +
            'the file marked as the README, else README.md, or a new ' +
            'README.md if the mission has none. Fails with 409 if the ' +
            'marked file is a PDF.',
    })
    @ApiOkResponse({
        description: 'Returns the file and version the README was saved as',
        type: MissionReadmeDto,
    })
    async updateMissionReadme(
        @ParameterUuid('uuid') uuid: string,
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

    @Put(':uuid/readme-file')
    @HttpCode(204)
    @CanWriteMissionByBody(fromParameter('uuid'))
    @ApiOperation({
        summary: 'Choose the file shown as the README of a mission',
        description:
            'Marks a Markdown file or PDF of the mission as its README. ' +
            'With null, the file called README.md is the README again. The ' +
            'mark is removed when the file is deleted or moved to another ' +
            'mission.',
    })
    @OutputDto(null)
    @ApiNoContentResponse({ description: 'The README file was set' })
    async setMissionReadmeFile(
        @ParameterUuid('uuid') uuid: string,
        @Body() dto: SetMissionReadmeFileDto,
    ): Promise<void> {
        await this.missionReadmeService.setReadmeFile(uuid, dto.fileUuid);
    }
}
