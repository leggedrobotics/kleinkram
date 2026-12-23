import logger from '@/logger';
import { clientIp } from '@/routing/client-ip';
import { maskDownloadToken } from '@kleinkram/backend-common/tracing/download-token';
import { ExecutionContext, Injectable } from '@nestjs/common';
import { ThrottlerGuard, ThrottlerLimitDetail } from '@nestjs/throttler';
import { Request } from 'express';

@Injectable()
export class ThrottlerLoggerGuard extends ThrottlerGuard {
    protected async throwThrottlingException(
        context: ExecutionContext,
        throttlerLimitDetail: ThrottlerLimitDetail,
    ): Promise<void> {
        const request = context.switchToHttp().getRequest<Request>();
        const ip = clientIp(request);

        logger.warn(
            `Throttling request from IP: ${String(ip)} Endpoint: ${request.method} ${maskDownloadToken(request.originalUrl)}. Limit exceeded: ${String(throttlerLimitDetail.limit)} requests within ${String(throttlerLimitDetail.ttl)}ms`,
        );

        await super.throwThrottlingException(context, throttlerLimitDetail);
    }

    protected getErrorMessage(
        _context: ExecutionContext,
        { timeToBlockExpire }: ThrottlerLimitDetail,
    ): Promise<string> {
        // the same wait as the Retry-After header, in seconds
        const seconds = Math.max(1, timeToBlockExpire);
        return Promise.resolve(
            `Too many requests from your address. Try again in ${seconds.toString()} ${seconds === 1 ? 'second' : 'seconds'}.`,
        );
    }
}
