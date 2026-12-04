import { OutputDto } from '@/decorators';
import { Controller, Get, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { PrometheusController } from '@willsoto/nestjs-prometheus';
import { Response } from 'express';

/**
 * Serves `/metrics`. The body is Prometheus text, not a DTO, so the response
 * validation that runs in development and tests skips it. `PrometheusModule`
 * sets the same path at runtime; it is spelled out for the scripts that scan
 * the controller files. Like the library's default controller, it stays out of
 * the OpenAPI document.
 */
@ApiExcludeController()
@Controller('metrics')
export class MetricsController extends PrometheusController {
    @Get()
    @OutputDto(null)
    override async index(
        @Res({ passthrough: true }) response: Response,
    ): Promise<string> {
        return super.index(response);
    }
}
