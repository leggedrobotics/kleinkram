import { TriggerService } from '@/services/trigger.service';
import { ParameterUuid } from '@/validation/parameter-decorators';
import {
    ActionTriggerDto,
    ActionTriggerQueryDto,
    CreateActionTriggerDto,
    UpdateActionTriggerDto,
} from '@kleinkram/api-dto';
import {
    Body,
    Controller,
    Delete,
    Get,
    Patch,
    Post,
    Query,
    Res,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { ApiCreatedResponse, ApiOkResponse, OutputDto } from '../../decorators';
import { actionKeyOf, AddUser, AuthHeader } from '../auth/parameter-decorator';
import {
    CanDeleteTrigger,
    CanModifyTrigger,
    CanReadTrigger,
    CanRunTriggerTemplate,
    CanWriteMissionByBody,
    fromBody,
    LoggedIn,
} from '../auth/roles.decorator';

@ApiTags('Triggers')
@Controller('triggers')
export class TriggerController {
    constructor(private readonly triggerService: TriggerService) {}

    @Get()
    @LoggedIn()
    @ApiOkResponse({
        type: ActionTriggerDto,
        isArray: true,
        headers: {
            // eslint-disable-next-line @typescript-eslint/naming-convention
            'X-Total-Count': {
                description: 'Number of matching triggers.',
                schema: { type: 'integer' },
            },
        },
    })
    async findAll(
        @AddUser() auth: AuthHeader,
        @Query() query: ActionTriggerQueryDto,
        @Res({ passthrough: true }) response: Response,
    ): Promise<ActionTriggerDto[]> {
        const actionKey = actionKeyOf(auth);
        const scopedMissionUuid = actionKey
            ? actionKey.mission.uuid
            : query.missionUuid;
        const { triggers, count } = await this.triggerService.findAll(
            auth.user,
            scopedMissionUuid,
            actionKey,
            { skip: query.skip, take: query.take },
        );
        response.setHeader('X-Total-Count', count);
        return triggers;
    }

    @Get(':uuid')
    @CanReadTrigger()
    @ApiOkResponse({ type: ActionTriggerDto })
    async findOne(
        @ParameterUuid('uuid') uuid: string,
    ): Promise<ActionTriggerDto> {
        return this.triggerService.findOne(uuid);
    }

    @Post()
    // A trigger runs actions as its creator, and running an action needs
    // Write on the mission, so creating one needs Write too.
    @CanWriteMissionByBody(fromBody('missionUuid'))
    @CanRunTriggerTemplate()
    @ApiCreatedResponse({ type: ActionTriggerDto })
    async create(
        @Body() dto: CreateActionTriggerDto,
        @AddUser() auth: AuthHeader,
    ): Promise<ActionTriggerDto> {
        return this.triggerService.create(dto, auth.user);
    }

    @Patch(':uuid')
    @CanModifyTrigger()
    @CanRunTriggerTemplate()
    @ApiOkResponse({ type: ActionTriggerDto })
    async update(
        @ParameterUuid('uuid') uuid: string,
        @Body() dto: UpdateActionTriggerDto,
        @AddUser() auth: AuthHeader,
    ): Promise<ActionTriggerDto> {
        return this.triggerService.update(uuid, dto, auth.user);
    }

    @Delete(':uuid')
    @CanDeleteTrigger()
    @OutputDto(null)
    async remove(@ParameterUuid('uuid') uuid: string): Promise<void> {
        return this.triggerService.delete(uuid);
    }
}
