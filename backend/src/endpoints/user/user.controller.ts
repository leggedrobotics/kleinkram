import { ApiCreatedResponse, ApiOkResponse, OutputDto } from '@/decorators';
import { SessionService } from '@/services/session.service';
import { UserEmailService } from '@/services/user-email.service';
import { UserService } from '@/services/user.service';
import {
    ApiKeysDto,
    ChangeUserEmailDto,
    ChangeUserRoleDto,
    CurrentAPIUserDto,
    NoQueryParametersDto,
    PaginatedQueryDto,
    PermissionsDto,
    ResolveUsersDto,
    SessionsDto,
    SortablePaginatedQueryDto,
    SuccessResponseDto,
    UserDto,
    UserSearchResultsDto,
    UsersDto,
} from '@kleinkram/api-dto';
import {
    Body,
    Controller,
    Delete,
    Get,
    HttpCode,
    NotFoundException,
    Param,
    ParseUUIDPipe,
    Post,
    Put,
    Query,
} from '@nestjs/common';
import {
    ApiOperation,
    ApiCreatedResponse as SwaggerApiCreatedResponse,
} from '@nestjs/swagger';
import { AddUser, AuthHeader } from '../auth/parameter-decorator';
import {
    AdminOnly,
    LoggedIn,
    NoApiKeys,
    UserOnly,
} from '../auth/roles.decorator';

@Controller('users')
export class UserController {
    constructor(
        private readonly userService: UserService,
        private readonly sessionService: SessionService,
        private readonly userEmailService: UserEmailService,
    ) {}

    @Post('admin/claim')
    @UserOnly()
    @ApiCreatedResponse({
        description: 'Claimed admin',
        type: CurrentAPIUserDto,
    })
    async claimAdmin(@AddUser() user: AuthHeader): Promise<CurrentAPIUserDto> {
        return this.userService.claimAdmin(user);
    }

    @Get()
    @AdminOnly()
    @ApiOkResponse({
        description: 'All users',
        type: UsersDto,
    })
    async allUsers(@Query() query: PaginatedQueryDto): Promise<UsersDto> {
        return this.userService.findAll(query.skip, query.take);
    }

    @Get('me')
    @LoggedIn()
    @ApiOperation({ summary: 'Get the currently logged in user' })
    @ApiOkResponse({
        description: 'The currently logged in user',
        type: CurrentAPIUserDto,
    })
    async me(
        @Query() _query: NoQueryParametersDto,
        @AddUser() user: AuthHeader,
    ): Promise<CurrentAPIUserDto> {
        return await this.userService.me(user);
    }

    @Post('promote')
    @AdminOnly()
    @ApiCreatedResponse({
        description: 'Claimed admin',
        type: UserDto,
    })
    async promoteUser(@Body() body: ChangeUserRoleDto): Promise<UserDto> {
        return this.userService.promoteUser(body.email);
    }

    @Post('demote')
    @AdminOnly()
    @ApiCreatedResponse({
        description: 'Claimed admin',
        type: UserDto,
    })
    async demoteUser(@Body() body: ChangeUserRoleDto): Promise<UserDto> {
        return this.userService.demoteUser(body.email);
    }

    @Get('search')
    @LoggedIn()
    @ApiOperation({
        summary: 'Search users by name or full email address',
        description:
            'Admins find all users by name. Everyone else finds by name only the users they share a custom or affiliation group with or who are granted directly on a project they are on, and other users only by their full email address. Lookups by full email address are limited per user; past the limit the endpoint answers 429.',
    })
    @OutputDto(UserSearchResultsDto)
    async search(
        @Query() query: PaginatedQueryDto,
        @AddUser() authHeader: AuthHeader,
    ): Promise<UserSearchResultsDto> {
        return this.userService.search(
            authHeader.user,
            query.search ?? '',
            query.skip,
            query.take,
        );
    }

    @Get('me/permissions')
    @LoggedIn()
    @NoApiKeys()
    @ApiOkResponse({
        type: PermissionsDto,
        description: 'The permissions of the currently logged in user',
    })
    async permissions(
        @AddUser() authHeader: AuthHeader,
    ): Promise<PermissionsDto> {
        return this.userService.getUserPermissions(authHeader.user.uuid);
    }

    @Get('me/api-keys')
    @LoggedIn()
    @ApiOperation({ summary: 'Get API key metadata for the current user' })
    @ApiOkResponse({
        description: 'API key metadata (excluding secret key values)',
        type: ApiKeysDto,
    })
    async apiKeys(
        @AddUser() authHeader: AuthHeader,
        @Query() query: SortablePaginatedQueryDto,
    ): Promise<ApiKeysDto> {
        return this.userService.getApiKeysForUser(
            authHeader.user.uuid,
            query.skip,
            query.take,
            query.sortBy ?? 'createdAt',
            query.sortOrder,
        );
    }

    @Post('resolve')
    @LoggedIn()
    @ApiOperation({ summary: 'Resolve a list of User UUIDs to their names' })
    @OutputDto(null)
    @SwaggerApiCreatedResponse({
        description: 'Mapping from user UUIDs to their display names',
        schema: {
            type: 'object',
            additionalProperties: { type: 'string' },
        },
    })
    async resolve(
        @Body() body: ResolveUsersDto,
    ): Promise<Record<string, string>> {
        return this.userService.resolveUsers(body.uuids);
    }

    @Get('me/sessions')
    @UserOnly()
    @ApiOperation({
        summary: 'List the active logins (web app and CLI) of the current user',
    })
    @ApiOkResponse({ description: 'Active sessions', type: SessionsDto })
    async sessions(
        @Query() _query: NoQueryParametersDto,
        @AddUser() authHeader: AuthHeader,
    ): Promise<SessionsDto> {
        return {
            sessions: await this.sessionService.listActive(
                authHeader.user.uuid,
                authHeader.sessionUuid,
            ),
        };
    }

    @Delete('me/sessions/:uuid')
    @UserOnly()
    @ApiOperation({
        summary: 'Sign out one login of the current user',
        description:
            'Ends the session on the server: its access token stops working at once and its refresh token cannot be used again.',
    })
    @ApiOkResponse({ description: 'Session ended', type: SuccessResponseDto })
    async revokeSession(
        @Param('uuid', new ParseUUIDPipe()) uuid: string,
        @AddUser() authHeader: AuthHeader,
    ): Promise<SuccessResponseDto> {
        const revoked = await this.sessionService.revoke(
            uuid,
            'user',
            authHeader.user.uuid,
        );
        if (!revoked) throw new NotFoundException('Session not found');
        return { success: true };
    }

    @Post('me/sessions/revoke-others')
    @HttpCode(200)
    @UserOnly()
    @ApiOperation({
        summary: 'Sign out all other logins of the current user',
        description: 'Keeps the session of this request.',
    })
    @ApiOkResponse({ description: 'Sessions ended', type: SuccessResponseDto })
    async revokeOtherSessions(
        @AddUser() authHeader: AuthHeader,
    ): Promise<SuccessResponseDto> {
        await this.sessionService.revokeAllOfUser(
            authHeader.user.uuid,
            'user',
            authHeader.sessionUuid,
        );
        return { success: true };
    }

    @Post(':uuid/sessions/revoke')
    @HttpCode(200)
    @AdminOnly()
    @ApiOperation({
        summary: 'Sign out all logins of a user (admin)',
        description:
            'For example when someone leaves: every web and CLI session of the user ends at once.',
    })
    @ApiOkResponse({ description: 'Sessions ended', type: SuccessResponseDto })
    async revokeSessionsOfUser(
        @Param('uuid', new ParseUUIDPipe()) uuid: string,
    ): Promise<SuccessResponseDto> {
        await this.sessionService.revokeAllOfUser(uuid, 'admin');
        return { success: true };
    }

    @Put(':uuid/email')
    @HttpCode(200)
    @AdminOnly()
    @ApiOperation({
        summary: 'Change the email of a user (admin)',
        description:
            'Sets the email of the user and moves the user into the affiliation groups of the new address and out of all others. Every web and CLI session of the user ends. The next sign-in needs a GitHub or Google account where the new address is verified. The change is recorded in the audit log.',
    })
    @ApiOkResponse({ description: 'Email changed', type: SuccessResponseDto })
    async changeEmail(
        @Param('uuid', new ParseUUIDPipe()) uuid: string,
        @Body() body: ChangeUserEmailDto,
        @AddUser() authHeader: AuthHeader,
    ): Promise<SuccessResponseDto> {
        await this.userEmailService.changeEmail(
            authHeader.user,
            uuid,
            body.email,
        );
        return { success: true };
    }
}
