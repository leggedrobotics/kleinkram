import { ApiOkResponse, OutputDto } from '@/decorators';
import {
    LichtblickCaller,
    LichtblickService,
} from '@/services/lichtblick.service';
import { ParameterUuid } from '@/validation/parameter-decorators';
import {
    CreateLichtblickLayoutDto,
    LichtblickDeletedLayoutResponseDto,
    LichtblickExtensionListResponseDto,
    LichtblickFavoriteLayoutsResponseDto,
    LichtblickLayoutListResponseDto,
    LichtblickLayoutResponseDto,
    LichtblickSavedLayoutResponseDto,
    LichtblickTokenDto,
    LichtblickTokenRequestDto,
    UpdateLichtblickLayoutDto,
} from '@kleinkram/api-dto';
import {
    Body,
    Controller,
    Delete,
    ForbiddenException,
    Get,
    HttpCode,
    Post,
    Put,
    Req,
    UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiResponse } from '@nestjs/swagger';
import { Request } from 'express';
import { fromBody } from '../auth/access-source';
import { AddUser, AuthHeader } from '../auth/parameter-decorator';
import { CanReadMission, NoApiKeys } from '../auth/roles.decorator';
import {
    AddLichtblickCaller,
    LichtblickTokenGuard,
} from './lichtblick-token.guard';

@Controller('lichtblick')
export class LichtblickTokenController {
    constructor(private readonly lichtblickService: LichtblickService) {}

    @Post('token')
    @CanReadMission(fromBody('missionUuid'))
    @NoApiKeys()
    @ApiOperation({
        summary: 'Get a token for the Lichtblick layout API',
        description:
            "The Kleinkram frontend hands this token to the embedded Lichtblick, which sends it with every request to `/integrations/lichtblick/`. It is valid for the layouts of the mission's project. Only a signed-in user gets one; API keys are refused.",
    })
    @ApiOkResponse({ description: 'The token', type: LichtblickTokenDto })
    async createToken(
        @Body() body: LichtblickTokenRequestDto,
        @AddUser() auth: AuthHeader,
    ): Promise<LichtblickTokenDto> {
        // The token acts with the user's own rights, which a key's scope,
        // rights and revocation would not limit. `NoApiKeys` refuses personal
        // keys; this refuses action keys.
        if (auth.apiKey !== undefined) {
            throw new ForbiddenException('API keys cannot do this');
        }
        return this.lichtblickService.createToken(auth.user, body.missionUuid);
    }
}

const envelope = <T>(
    request: Request,
    data: T,
): { data: T; timestamp: string; path: string } => ({
    data,
    timestamp: new Date().toISOString(),
    path: request.path,
});

/**
 * Lichtblick's remote layout API, called by the embedded Lichtblick with a
 * token from `POST /lichtblick/token`. A workspace is a project.
 */
@Controller('integrations/lichtblick')
@UseGuards(LichtblickTokenGuard)
@ApiResponse({ status: 401, description: 'Missing or invalid token' })
export class LichtblickLayoutController {
    constructor(private readonly lichtblickService: LichtblickService) {}

    @Get('workspaces/:workspace/layouts')
    @ApiOperation({ summary: 'List the layouts shared with the project' })
    @ApiOkResponse({
        description: 'The shared layouts',
        type: LichtblickLayoutListResponseDto,
    })
    async listLayouts(
        @ParameterUuid('workspace') workspace: string,
        @AddLichtblickCaller() caller: LichtblickCaller,
        @Req() request: Request,
    ): Promise<LichtblickLayoutListResponseDto> {
        return envelope(
            request,
            await this.lichtblickService.listLayouts(caller, workspace),
        );
    }

    @Post('workspaces/:workspace/layout')
    @HttpCode(200)
    @ApiOperation({
        summary: 'Share a layout with the project',
        description:
            'Needs write access to the project. Sharing a layout with the same `layoutId` again updates it.',
    })
    @ApiOkResponse({
        description: 'The shared layout',
        type: LichtblickSavedLayoutResponseDto,
    })
    async createLayout(
        @ParameterUuid('workspace') workspace: string,
        @Body() body: CreateLichtblickLayoutDto,
        @AddLichtblickCaller() caller: LichtblickCaller,
        @Req() request: Request,
    ): Promise<LichtblickSavedLayoutResponseDto> {
        const layout = await this.lichtblickService.createLayout(
            caller,
            workspace,
            body,
        );
        return envelope(request, { layout });
    }

    @Put('layouts/:id')
    @ApiOperation({
        summary: 'Change a shared layout',
        description: 'Needs write access to the project.',
    })
    @ApiOkResponse({
        description: 'The changed layout',
        type: LichtblickLayoutResponseDto,
    })
    async updateLayout(
        @ParameterUuid('id') id: string,
        @Body() body: UpdateLichtblickLayoutDto,
        @AddLichtblickCaller() caller: LichtblickCaller,
        @Req() request: Request,
    ): Promise<LichtblickLayoutResponseDto> {
        return envelope(
            request,
            await this.lichtblickService.updateLayout(caller, id, body),
        );
    }

    @Delete('workspaces/:workspace/layout/:id')
    @ApiOperation({
        summary: 'Delete a shared layout',
        description: 'Needs write access to the project.',
    })
    @ApiOkResponse({
        description: 'Whether the layout existed',
        type: LichtblickDeletedLayoutResponseDto,
    })
    async deleteLayout(
        @ParameterUuid('workspace') workspace: string,
        @ParameterUuid('id') id: string,
        @AddLichtblickCaller() caller: LichtblickCaller,
        @Req() request: Request,
    ): Promise<LichtblickDeletedLayoutResponseDto> {
        return envelope(
            request,
            await this.lichtblickService.deleteLayout(caller, workspace, id),
        );
    }

    @Get('profile/favorite-layouts')
    @ApiOperation({ summary: "List the user's starred layouts" })
    @ApiOkResponse({
        description: 'UUIDs of the starred layouts of the project',
        type: LichtblickFavoriteLayoutsResponseDto,
    })
    async listFavorites(
        @AddLichtblickCaller() caller: LichtblickCaller,
        @Req() request: Request,
    ): Promise<LichtblickFavoriteLayoutsResponseDto> {
        return envelope(request, {
            favoriteLayouts: await this.lichtblickService.listFavorites(caller),
        });
    }

    @Put('profile/favorite-layouts/:id')
    @HttpCode(204)
    @OutputDto(null)
    @ApiOperation({ summary: 'Star a layout' })
    @ApiResponse({ status: 204, description: 'The layout is starred' })
    async addFavorite(
        @ParameterUuid('id') id: string,
        @AddLichtblickCaller() caller: LichtblickCaller,
    ): Promise<void> {
        await this.lichtblickService.addFavorite(caller, id);
    }

    @Delete('profile/favorite-layouts/:id')
    @HttpCode(204)
    @OutputDto(null)
    @ApiOperation({ summary: 'Remove the star from a layout' })
    @ApiResponse({ status: 204, description: 'The layout is not starred' })
    async removeFavorite(
        @ParameterUuid('id') id: string,
        @AddLichtblickCaller() caller: LichtblickCaller,
    ): Promise<void> {
        await this.lichtblickService.removeFavorite(caller, id);
    }

    @Get('workspaces/:workspace/extensions')
    @ApiOperation({
        summary: 'List Lichtblick extensions',
        description:
            'Always empty; users install extensions in their own browser.',
    })
    @ApiOkResponse({
        description: 'No extensions',
        type: LichtblickExtensionListResponseDto,
    })
    listExtensions(
        @ParameterUuid('workspace') _workspace: string,
        @Req() request: Request,
    ): LichtblickExtensionListResponseDto {
        return envelope(request, []);
    }
}
