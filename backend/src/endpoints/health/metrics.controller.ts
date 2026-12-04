import { OutputDto } from '@/decorators';
import { Controller, Get, Res } from '@nestjs/common';
import { PrometheusController } from '@willsoto/nestjs-prometheus';
import { Response } from 'express';

/**
 * Serves `/metrics` (the path comes from `PrometheusModule.register`). The
 * body is Prometheus text, not a DTO, so the response validation that runs in
 * development and tests skips it.
 */
@Controller()
export class MetricsController extends PrometheusController {
    @Get()
    @OutputDto(null)
    override async index(
        @Res({ passthrough: true }) response: Response,
    ): Promise<string> {
        return super.index(response);
    }
}
