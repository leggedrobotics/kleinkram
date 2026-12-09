import {
    ActionTemplateDto,
    ActionTemplatesDto,
    ActionTemplatesQueryDto,
    ChangeTemplateOwnerDto,
    ChangeTemplateVisibilityDto,
    CreateTemplateDto,
    PaginatedQueryDto,
    TemplateOwnerOptionsDto,
    UpdateTemplateDto,
} from '@kleinkram/api-dto';
import {
    BadRequestException,
    Body,
    Controller,
    Delete,
    Get,
    HttpCode,
    HttpStatus,
    Post,
    Put,
    Query,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';

import { ApiCreatedResponse, ApiOkResponse, OutputDto } from '@/decorators';
import { TemplateService } from '@/services/template.service';
import { ParameterUuid } from '@/validation/parameter-decorators';
import { ActionTemplateAvailabilityDto } from '@kleinkram/api-dto';
import { AddUser, AuthHeader } from '../auth/parameter-decorator';
import { CanCreate, LoggedIn, UserOnly } from '../auth/roles.decorator';

@ApiTags('Templates')
@Controller('templates')
export class TemplatesController {
    constructor(private readonly templateService: TemplateService) {}

    @Post()
    @CanCreate()
    @ApiOperation({ summary: 'Create a new action template' })
    @ApiCreatedResponse({ type: ActionTemplateDto })
    async createNewTemplate(
        @Body() dto: CreateTemplateDto,
        @AddUser() user: AuthHeader,
    ): Promise<ActionTemplateDto> {
        return this.templateService.create(dto, user);
    }

    @Post(':uuid/versions')
    @UserOnly()
    @ApiOperation({ summary: 'Create a new version of an existing template' })
    @ApiCreatedResponse({ type: ActionTemplateDto })
    async createNewTemplateVersion(
        @ParameterUuid('uuid') uuid: string,
        @Body() dto: UpdateTemplateDto,
        @AddUser() user: AuthHeader,
    ): Promise<ActionTemplateDto> {
        return this.templateService.createVersion(uuid, dto, user);
    }

    @Get()
    @LoggedIn()
    @ApiOperation({ summary: 'List action templates' })
    @ApiOkResponse({
        description: 'List of action templates',
        type: ActionTemplatesDto,
    })
    async findAllTemplates(
        @Query() query: ActionTemplatesQueryDto,
        @AddUser() user: AuthHeader,
    ): Promise<ActionTemplatesDto> {
        return this.templateService.findAll(
            query.skip,
            query.take,
            user,
            query.search,
            query.includeArchived,
        );
    }

    @Get('availability')
    @CanCreate()
    @ApiOperation({ summary: 'Check if a template name is available' })
    @ApiOkResponse({ type: ActionTemplateAvailabilityDto })
    async checkTemplateNameAvailability(
        @Query('name') name: string | undefined,
    ): Promise<ActionTemplateAvailabilityDto> {
        // TypeORM can't compare with `undefined`; a missing name is the
        // client's mistake, not a server error
        if (typeof name !== 'string' || name.trim() === '') {
            throw new BadRequestException('name is required');
        }
        const available = await this.templateService.isNameAvailable(name);
        return { available };
    }

    @Get('owner-options')
    @UserOnly()
    @ApiOperation({
        summary: 'List the owners you may give an action template',
    })
    @ApiOkResponse({ type: TemplateOwnerOptionsDto })
    async findTemplateOwnerOptions(
        @AddUser() user: AuthHeader,
    ): Promise<TemplateOwnerOptionsDto> {
        return this.templateService.ownerOptions(user);
    }

    @Put(':uuid/owner')
    @UserOnly()
    @ApiOperation({
        summary: 'Give every version of a template to another owner',
    })
    @ApiOkResponse({ type: ActionTemplateDto })
    async changeTemplateOwner(
        @ParameterUuid('uuid') uuid: string,
        @Body() dto: ChangeTemplateOwnerDto,
        @AddUser() user: AuthHeader,
    ): Promise<ActionTemplateDto> {
        return this.templateService.changeOwner(uuid, dto, user);
    }

    @Put(':uuid/visibility')
    @UserOnly()
    @ApiOperation({
        summary: 'Set who sees and runs every version of a template',
    })
    @ApiOkResponse({ type: ActionTemplateDto })
    async changeTemplateVisibility(
        @ParameterUuid('uuid') uuid: string,
        @Body() dto: ChangeTemplateVisibilityDto,
        @AddUser() user: AuthHeader,
    ): Promise<ActionTemplateDto> {
        return this.templateService.changeVisibility(uuid, dto, user);
    }

    @Get(':uuid/revisions')
    @LoggedIn()
    @ApiOperation({ summary: 'Get history/revisions of a template' })
    @ApiOkResponse({ type: ActionTemplatesDto })
    async findTemplateRevisions(
        @ParameterUuid('uuid') uuid: string,
        @Query() query: PaginatedQueryDto,
        @AddUser() user: AuthHeader,
    ): Promise<ActionTemplatesDto> {
        return this.templateService.findRevisions(
            uuid,
            query.skip,
            query.take,
            user,
        );
    }

    @Delete(':uuid')
    @UserOnly()
    @HttpCode(HttpStatus.NO_CONTENT)
    @ApiOperation({ summary: 'Archive or delete a template' })
    @OutputDto(null)
    async removeTemplate(
        @ParameterUuid('uuid') uuid: string,
        @AddUser() user: AuthHeader,
    ): Promise<void> {
        await this.templateService.delete(uuid, user);
    }
}
