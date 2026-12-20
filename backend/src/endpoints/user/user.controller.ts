import { ApiCreatedResponse, ApiOkResponse, OutputDto } from '@/decorators';
import { AuthAuditService, originOf } from '@/services/auth-audit.service';
import { SessionService } from '@/services/session.service';
import { UserEmailService } from '@/services/user-email.service';
import { UserSignOutService } from '@/services/user-sign-out.service';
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
    SignedOutDto,
    SignInEventsDto,
    SignOutUserDto,
    SortablePaginatedQueryDto,
    SuccessResponseDto,
    UserDto,
    UsersDto,
    UserSearchResultsDto,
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
    Req,
} from '@nestjs/common';
import {
    ApiOperation,
    ApiCreatedResponse as SwaggerApiCreatedResponse,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { AddUser, AuthHeader } from '../auth/parameter-decorator';
import { AdminOnly, LoggedIn, UserOnly } from '../auth/roles.decorator';

/** How many of their own sign-in events a user sees at most. */
const OWN_SIGN_INS_LIMIT = 100;

@Controller('users')
export class UserController {
    constructor(
        private readonly userService: UserService,
        private readonly sessionService: SessionService,
        private readonly userEmailService: UserEmailService,
        private readonly authAudit: AuthAuditService,
        private readonly userSignOutService: UserSignOutService,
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
    @UserOnly()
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
    @UserOnly()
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
        @Req() request: Request,
    ): Promise<SuccessResponseDto> {
        const revoked = await this.sessionService.revoke(
            uuid,
            'user',
            authHeader.user.uuid,
        );
        if (!revoked) throw new NotFoundException('Session not found');
        await this.authAudit.recordSessionRevoked(
            authHeader.user.uuid,
            authHeader.user.uuid,
            uuid,
            'user',
            originOf(request),
        );
        return { success: true };
    }

    @Post('me/sessions/revoke-others')
    @HttpCode(200)
    @UserOnly()
    @ApiOperation({
        summary: 'Sign out all other logins of the current user',
        description:
            'Keeps the session of this request. With `revokeApiKeys`, also revokes your personal API keys.',
    })
    @ApiOkResponse({ description: 'Sessions ended', type: SignedOutDto })
    async revokeOtherSessions(
        @Body() body: SignOutUserDto,
        @AddUser() authHeader: AuthHeader,
        @Req() request: Request,
    ): Promise<SignedOutDto> {
        return this.userSignOutService.signOut(
            authHeader.user,
            authHeader.user.uuid,
            {
                reason: 'user',
                keepSessionUuid: authHeader.sessionUuid,
                revokeApiKeys: body.revokeApiKeys ?? false,
                origin: originOf(request),
            },
        );
    }

    @Get('me/sign-ins')
    @UserOnly()
    @ApiOperation({
        summary: 'List the recent sign-ins of the current user',
        description:
            'Sign-ins, refused sign-ins, sign-outs and approved or denied CLI logins of the last 30 days, newest first.',
    })
    @ApiOkResponse({ description: 'Recent sign-ins', type: SignInEventsDto })
    async signIns(
        @Query() _query: NoQueryParametersDto,
        @AddUser() authHeader: AuthHeader,
    ): Promise<SignInEventsDto> {
        return {
            events: await this.authAudit.listOwn(
                authHeader.user.uuid,
                OWN_SIGN_INS_LIMIT,
            ),
        };
    }

    @Post(':uuid/sessions/revoke')
    @HttpCode(200)
    @AdminOnly()
    @ApiOperation({
        summary: 'Sign out all logins of a user (admin)',
        description:
            'For example when someone leaves: every web and CLI session of the user ends at once. With `revokeApiKeys`, the personal API keys of the user stop working as well.',
    })
    @ApiOkResponse({ description: 'Sessions ended', type: SignedOutDto })
    async revokeSessionsOfUser(
        @Param('uuid', new ParseUUIDPipe()) uuid: string,
        @Body() body: SignOutUserDto,
        @AddUser() authHeader: AuthHeader,
        @Req() request: Request,
    ): Promise<SignedOutDto> {
        return this.userSignOutService.signOut(authHeader.user, uuid, {
            reason: 'admin',
            revokeApiKeys: body.revokeApiKeys ?? false,
            origin: originOf(request),
        });
    }

    @Put(':uuid/email')
    @HttpCode(200)
    @AdminOnly()
    @ApiOperation({
        summary: 'Change the email of a user (admin)',
        description:
            'Sets the email of the user and moves the user into the affiliation groups of the new address and out of all others. Every web and CLI session of the user ends, and the personal API keys of the user are revoked. The next sign-in needs an account at a login provider (GitHub, Google or OIDC) where the new address is verified. The change is recorded in the audit log.',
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
