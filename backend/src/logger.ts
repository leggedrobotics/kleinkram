import { Injectable, LoggerService } from '@nestjs/common';
import { context, isSpanContextValid, trace } from '@opentelemetry/api';
import { TransformableInfo } from 'logform';
import winston, { transports } from 'winston';
import LokiTransport from 'winston-loki';
import { appVersion } from './app-version';
import { currentRequestId } from './routing/request-id';

const messageOnly = winston.format.printf(
    ({ level, message }: TransformableInfo): string => {
        // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
        return `[${level.toUpperCase()}]: ${message}`;
    },
);

/**
 * Records the request ID (see `routing/request-id.ts`) as `trace_id`: the
 * active span's trace ID, or the request's own ID when tracing is disabled.
 * A line that names its `trace_id` keeps it.
 */
const traceIdFormat = winston.format((info) => {
    if (typeof info.trace_id === 'string' && info.trace_id !== '') {
        return info;
    }
    const spanContext = trace.getSpan(context.active())?.spanContext();
    const traceId =
        spanContext && isSpanContextValid(spanContext)
            ? spanContext.traceId
            : currentRequestId();
    if (traceId !== undefined) {
        info.trace_id = traceId;
    }
    return info;
});

const logger = winston.createLogger({
    level: 'debug',
    levels: winston.config.npm.levels,
    format: winston.format.combine(
        traceIdFormat(), // Add trace ID to the log format
        winston.format.json(), // Keep the JSON format
    ),
    transports: [
        new transports.Console({ format: messageOnly }),
        new LokiTransport({
            host: 'http://loki:3100',
            interval: 5,
            labels: {
                job: 'backend',

                // eslint-disable-next-line @typescript-eslint/naming-convention
                container_id: process.env.HOSTNAME,
                version: appVersion,
            },
            json: true,
            format: winston.format.json(),
            replaceTimestamp: true,
        }),
    ],
});

@Injectable()
export class NestLoggerWrapper implements LoggerService {
    // Messages to filter out from console logs (reduce initialization spam)
    private shouldFilterMessage(message: string): boolean {
        const filters = [
            'dependencies initialized',
            'Mapped {/', // Route mapping logs
        ];
        return filters.some((filter) => message.includes(filter));
    }

    log(message: never, ...optionalParameters: never[]): void {
        // Filter out module initialization spam
        if (!this.shouldFilterMessage(String(message))) {
            logger.info(message, ...optionalParameters);
        }
    }

    fatal(message: never, ...optionalParameters: never[]): void {
        logger.error(message, ...optionalParameters);
    }

    error(message: never, ...optionalParameters: never[]): void {
        logger.error(message, ...optionalParameters);
    }

    warn(message: never, ...optionalParameters: never[]): void {
        logger.warn(message, ...optionalParameters);
    }

    debug?(message: never, ...optionalParameters: never[]): void {
        logger.debug(message, ...optionalParameters);
    }

    verbose?(message: never, ...optionalParameters: never[]): void {
        logger.verbose(message, ...optionalParameters);
    }
}

export default logger;
