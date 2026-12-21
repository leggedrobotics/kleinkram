import { ApiCreatedResponse, ApiOkResponse } from '@/decorators';
import { ApiKeyService } from '@/services/api-key.service';
import {
    ApiKeyRequestsDto,
    CreatedPersonalApiKeyDto,
    CreatePersonalApiKeyDto,
    FileEventsDto,
    NoQueryParametersDto,
    PaginatedQueryDto,
    PersonalApiKeyDto,
    PersonalApiKeysDto,
    RegeneratePersonalApiKeyDto,
    RenamePersonalApiKeyDto,
    SuccessResponseDto,
} from '@kleinkram/api-dto';
import {
    Body,
    Controller,
    Delete,
    ForbiddenException,
    Get,
    Param,
    ParseUUIDPipe,
    Patch,
    Post,
    Query,
} from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { AddUser, AuthHeader } from '../auth/parameter-decorator';
import { LoggedIn, UserOnly } from '../auth/roles.decorator';

/**
 * Personal API keys of the signed-in user. Managing keys needs a sign-in, so
 * a leaked key cannot issue itself a successor.
 */
@Controller('api-keys')
export class ApiKeyController {
    constructor(private readonly apiKeyService: ApiKeyService) {}

    @Get()
    @UserOnly()
    @ApiOperation({ summary: 'List your personal API keys' })
    @ApiOkResponse({
        description: 'Personal API keys',
        type: PersonalApiKeysDto,
    })
    async list(
        @Query() query: PaginatedQueryDto,
        @AddUser() auth: AuthHeader,
    ): Promise<PersonalApiKeysDto> {
        return this.apiKeyService.list(auth.user, query.skip, query.take);
    }

    @Get('current')
    @LoggedIn()
    @ApiOperation({
        summary: 'Describe the personal API key of this request',
        description:
            'For example to check a key before using it. Requests without a personal API key are answered with 403.',
    })
    @ApiOkResponse({ description: 'The key', type: PersonalApiKeyDto })
    async current(
        @Query() _query: NoQueryParametersDto,
        @AddUser() auth: AuthHeader,
    ): Promise<PersonalApiKeyDto> {
        if (!auth.apiKey) {
            throw new ForbiddenException('Not a personal API key');
        }
        return this.apiKeyService.describe(auth.apiKey);
    }

    @Post()
    @UserOnly()
    @ApiOperation({
        summary: 'Create a personal API key',
        description:
            'The response holds the key itself, which cannot be retrieved later.',
    })
    @ApiCreatedResponse({
        description: 'The new key',
        type: CreatedPersonalApiKeyDto,
    })
    async create(
        @Body() body: CreatePersonalApiKeyDto,
        @AddUser() auth: AuthHeader,
    ): Promise<CreatedPersonalApiKeyDto> {
        return this.apiKeyService.create(auth.user, auth.sessionUuid, body);
    }

    @Patch(':uuid')
    @UserOnly()
    @ApiOperation({ summary: 'Rename a personal API key' })
    @ApiOkResponse({ description: 'The key', type: PersonalApiKeyDto })
    async rename(
        @Param('uuid', new ParseUUIDPipe()) uuid: string,
        @Body() body: RenamePersonalApiKeyDto,
        @AddUser() auth: AuthHeader,
    ): Promise<PersonalApiKeyDto> {
        return this.apiKeyService.rename(auth.user, uuid, body.name);
    }

    @Post(':uuid/regenerate')
    @UserOnly()
    @ApiOperation({
        summary: 'Replace a personal API key',
        description:
            'Issues a new key with the same name and access and revokes the old one at once. Works on expired keys too.',
    })
    @ApiCreatedResponse({
        description: 'The new key',
        type: CreatedPersonalApiKeyDto,
    })
    async regenerate(
        @Param('uuid', new ParseUUIDPipe()) uuid: string,
        @Body() body: RegeneratePersonalApiKeyDto,
        @AddUser() auth: AuthHeader,
    ): Promise<CreatedPersonalApiKeyDto> {
        return this.apiKeyService.regenerate(
            auth.user,
            auth.sessionUuid,
            uuid,
            body.expiresAt,
        );
    }

    @Delete(':uuid')
    @UserOnly()
    @ApiOperation({
        summary: 'Revoke a personal API key',
        description: 'The key stops working at once.',
    })
    @ApiOkResponse({ description: 'Key revoked', type: SuccessResponseDto })
    async revoke(
        @Param('uuid', new ParseUUIDPipe()) uuid: string,
        @AddUser() auth: AuthHeader,
    ): Promise<SuccessResponseDto> {
        await this.apiKeyService.revoke(auth.user, uuid);
        return { success: true };
    }

    @Get(':uuid/requests')
    @UserOnly()
    @ApiOperation({ summary: 'List the requests made with a personal API key' })
    @ApiOkResponse({ description: 'Requests', type: ApiKeyRequestsDto })
    async requests(
        @Param('uuid', new ParseUUIDPipe()) uuid: string,
        @Query() query: PaginatedQueryDto,
        @AddUser() auth: AuthHeader,
    ): Promise<ApiKeyRequestsDto> {
        return this.apiKeyService.requests(
            auth.user,
            uuid,
            query.skip,
            query.take,
        );
    }

    @Get(':uuid/file-events')
    @UserOnly()
    @ApiOperation({
        summary: 'List the file changes made with a personal API key',
    })
    @ApiOkResponse({ description: 'File events', type: FileEventsDto })
    async fileEvents(
        @Param('uuid', new ParseUUIDPipe()) uuid: string,
        @Query() query: PaginatedQueryDto,
        @AddUser() auth: AuthHeader,
    ): Promise<FileEventsDto> {
        return this.apiKeyService.fileEvents(
            auth.user,
            uuid,
            query.skip,
            query.take,
        );
    }
}
