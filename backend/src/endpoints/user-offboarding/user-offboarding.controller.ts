import { ApiOkResponse } from '@/decorators';
import { originOf } from '@/services/auth-audit.service';
import { UserOffboardingService } from '@/services/user-offboarding.service';
import {
    DisableUserDto,
    SuccessResponseDto,
    UserDisabledDto,
    UserOffboardingDto,
} from '@kleinkram/api-dto';
import {
    Body,
    Controller,
    Get,
    HttpCode,
    Param,
    ParseUUIDPipe,
    Post,
    Req,
} from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import type { Request } from 'express';
import { AddUser, AuthHeader } from '../auth/parameter-decorator';
import { AdminOnly } from '../auth/roles.decorator';

@Controller('users')
export class UserOffboardingController {
    constructor(private readonly offboarding: UserOffboardingService) {}

    @Get(':uuid/offboarding')
    @AdminOnly()
    @ApiOperation({
        summary: 'What disabling a user would affect (admin)',
        description:
            'Counts the sessions, keys, links and actions that disabling the user ends, and lists what would be left without anyone to run or manage it.',
    })
    @ApiOkResponse({
        description: 'Offboarding summary',
        type: UserOffboardingDto,
    })
    async preview(
        @Param('uuid', new ParseUUIDPipe()) uuid: string,
    ): Promise<UserOffboardingDto> {
        return this.offboarding.preview(uuid);
    }

    @Post(':uuid/disable')
    @HttpCode(200)
    @AdminOnly()
    @ApiOperation({
        summary: 'Disable a user (admin)',
        description:
            'The user can no longer sign in. Their sessions end, their personal API keys and download links are revoked, their queued and running actions are canceled and their triggers stop, unless handed to another user in `transfers`. Their data and memberships stay. The last active admin cannot be disabled.',
    })
    @ApiOkResponse({ description: 'User disabled', type: UserDisabledDto })
    async disable(
        @Param('uuid', new ParseUUIDPipe()) uuid: string,
        @Body() body: DisableUserDto,
        @AddUser() authHeader: AuthHeader,
        @Req() request: Request,
    ): Promise<UserDisabledDto> {
        return this.offboarding.disable(
            authHeader.user,
            uuid,
            body,
            originOf(request),
        );
    }

    @Post(':uuid/enable')
    @HttpCode(200)
    @AdminOnly()
    @ApiOperation({
        summary: 'Enable a disabled user (admin)',
        description:
            'The user can sign in again and their memberships count again. Revoked sessions, API keys and download links stay revoked.',
    })
    @ApiOkResponse({ description: 'User enabled', type: SuccessResponseDto })
    async enable(
        @Param('uuid', new ParseUUIDPipe()) uuid: string,
        @AddUser() authHeader: AuthHeader,
    ): Promise<SuccessResponseDto> {
        await this.offboarding.enable(authHeader.user, uuid);
        return { success: true };
    }
}
