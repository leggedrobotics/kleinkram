import { OutputDto } from '@/decorators';
import { ThrottlerLoggerGuard } from '@/endpoints/trigger/throttler-logger.guard';
import { DownloadLinkService } from '@/services/download-link.service';
import { Controller, Get, Param, Res, UseGuards } from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Response } from 'express';

@Controller('download')
export class DownloadLinkController {
    constructor(private readonly downloadLinkService: DownloadLinkService) {}

    @Get(':token/:filename')
    // Every use writes to the audit log, and a link needs no account: the
    // limit per address keeps one client from filling the log. A download
    // manager opening 16 connections and retrying stays well below it.
    @UseGuards(ThrottlerLoggerGuard)
    @Throttle({ default: { limit: 60, ttl: 60_000 } })
    @ApiResponse({
        status: 302,
        description:
            'Records the download in the audit log of the file and redirects to the file in the storage.',
    })
    @ApiResponse({ status: 404, description: 'The link does not exist.' })
    @ApiResponse({
        status: 429,
        description:
            'More than 60 requests from the same address within a minute. `Retry-After` gives the seconds to wait.',
    })
    @ApiResponse({
        status: 410,
        description: 'The link has expired, or its file or version is deleted.',
    })
    @OutputDto(null)
    // No @LoggedIn() guard: whoever has the link may download, the signed
    // token is the guard.
    async download(
        @Param('token') token: string,
        @Res() response: Response,
    ): Promise<void> {
        const url = await this.downloadLinkService.use(token);
        // a cached redirect would download again without being recorded
        response.header('Cache-Control', 'no-store');
        response.redirect(url);
    }
}
