import { ApiOkResponse } from '@/decorators';
import { MyAccessService } from '@/services/my-access.service';
import { ParameterUuid } from '@/validation/parameter-decorators';
import { MyAccessDto } from '@kleinkram/api-dto';
import { Controller, Get } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { AddUser, AuthHeader } from '../auth/parameter-decorator';
import { CanReadMission, CanReadProject } from '../auth/roles.decorator';

/**
 * The current user's own rights on one project or mission. Lives next to the
 * other access routes so that the project and mission modules don't need the
 * access entities.
 */
@Controller()
export class MyAccessController {
    constructor(private readonly myAccessService: MyAccessService) {}

    @Get('projects/:uuid/my-access')
    @CanReadProject()
    @ApiOperation({
        summary: 'Get your own rights on a project',
        description:
            'Returns the rights of the current user on the project and every grant they come from.',
    })
    @ApiOkResponse({
        description: 'Your rights on the project',
        type: MyAccessDto,
    })
    async project(
        @ParameterUuid('uuid') uuid: string,
        @AddUser() auth: AuthHeader,
    ): Promise<MyAccessDto> {
        return this.myAccessService.forProject(uuid, auth.user);
    }

    @Get('missions/:uuid/my-access')
    @CanReadMission()
    @ApiOperation({
        summary: 'Get your own rights on a mission',
        description:
            'Returns the rights of the current user on the mission and every grant they come from: grants on the mission and on its project.',
    })
    @ApiOkResponse({
        description: 'Your rights on the mission',
        type: MyAccessDto,
    })
    async mission(
        @ParameterUuid('uuid') uuid: string,
        @AddUser() auth: AuthHeader,
    ): Promise<MyAccessDto> {
        return this.myAccessService.forMission(uuid, auth.user);
    }
}
