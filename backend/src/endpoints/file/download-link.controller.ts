import { OutputDto } from '@/decorators';
import { DownloadLinkService } from '@/services/download-link.service';
import { Controller, Get, Param, Res } from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';
import { Response } from 'express';

@Controller('download')
export class DownloadLinkController {
    constructor(private readonly downloadLinkService: DownloadLinkService) {}

    @Get(':token/:filename')
    @ApiResponse({
        status: 302,
        description:
            'Records the download in the audit log of the file and redirects to the file in the storage.',
    })
    @ApiResponse({ status: 404, description: 'The link does not exist.' })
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
