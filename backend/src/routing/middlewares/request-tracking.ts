import logger from '@/logger';
import {
    extractUserUuid,
    REQUEST_ID_HEADER,
    resolveRequestId,
    runWithRequestId,
    setResponseRequestId,
} from '@/routing/request-id';
import { maskDownloadToken } from '@kleinkram/backend-common/tracing/download-token';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

/** Polled every few seconds; an access log line each would only add noise. */
const UNLOGGED_PATHS = new Set(['/metrics', '/api/health']);

/**
 * The path without its query string, which can hold OAuth codes and link
 * signatures, and with the token of a download link masked.
 */
export const sanitizeRequestPath = (rawUrl: string): string =>
    maskDownloadToken(rawUrl.split('?')[0] ?? rawUrl);

const matchedRoute = (request: Request): string | undefined => {
    const route = request.route as { path?: unknown } | undefined;
    if (typeof route?.path !== 'string') return undefined;
    return `${request.baseUrl}${route.path}`;
};

/**
 * Gives every request its request ID (see `request-id.ts`), returns it in the
 * `X-Request-Id` header and writes one access log line per request once the
 * response is done. Registered before every other middleware, so responses
 * that a later middleware rejects carry the ID as well.
 */
export const requestTracking: RequestHandler = (
    request: Request,
    response: Response,
    next: NextFunction,
): void => {
    const requestId = resolveRequestId();
    setResponseRequestId(response, requestId);
    response.setHeader(REQUEST_ID_HEADER, requestId);

    const startNs = process.hrtime.bigint();
    const path = sanitizeRequestPath(request.originalUrl || request.url);

    if (request.method !== 'OPTIONS' && !UNLOGGED_PATHS.has(path)) {
        response.once('close', () => {
            const durationMs = Math.round(
                Number(process.hrtime.bigint() - startNs) / 1e6,
            );
            const aborted = !response.writableEnded;
            const route = matchedRoute(request);
            const userUuid = extractUserUuid(request);

            /* eslint-disable @typescript-eslint/naming-convention -- Loki field names */
            logger.info(
                `${request.method} ${path} ${response.statusCode.toString()} ${durationMs.toString()}ms${aborted ? ' (aborted)' : ''}`,
                {
                    // `close` can fire after the request's context ended
                    trace_id: requestId,
                    method: request.method,
                    path,
                    ...(route === undefined ? {} : { route }),
                    status: response.statusCode,
                    duration_ms: durationMs,
                    ...(userUuid === undefined ? {} : { user_uuid: userUuid }),
                    ...(aborted ? { aborted: true } : {}),
                },
            );
            /* eslint-enable @typescript-eslint/naming-convention */
        });
    }

    runWithRequestId(requestId, next);
};
