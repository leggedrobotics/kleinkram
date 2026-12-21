/**
 * The request ID that every response carries and every log line of the
 * request records as `trace_id`, so a user can quote it and an operator can
 * find the request in Loki and Tempo.
 *
 * Imports no application code, so the logger can use it.
 */
import { context, isSpanContextValid, trace } from '@opentelemetry/api';
import type { Request, Response } from 'express';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';

export const REQUEST_ID_HEADER = 'X-Request-Id';

const REQUEST_ID_LOCAL = 'requestId';

const storage = new AsyncLocalStorage<string>();

/** Runs `run`, the rest of a request, with `requestId` as its request ID. */
export const runWithRequestId = <T>(requestId: string, run: () => T): T =>
    storage.run(requestId, run);

/** The ID of the request being served, if code runs for a request. */
export const currentRequestId = (): string | undefined => storage.getStore();

/**
 * The trace ID of the active span, so the ID leads straight to the trace.
 * With tracing disabled (`OTEL_SDK_DISABLED=true`) there is no span, and a
 * random ID of the same format still ties the log lines of a request
 * together.
 */
export const resolveRequestId = (): string => {
    const spanContext = trace.getSpan(context.active())?.spanContext();
    if (spanContext && isSpanContextValid(spanContext)) {
        return spanContext.traceId;
    }
    return randomBytes(16).toString('hex');
};

export const setResponseRequestId = (
    response: Response,
    requestId: string,
): void => {
    response.locals[REQUEST_ID_LOCAL] = requestId;
};

export const getResponseRequestId = (
    response: Response,
): string | undefined => {
    const value: unknown = response.locals[REQUEST_ID_LOCAL];
    return typeof value === 'string' && value !== '' ? value : undefined;
};

/**
 * The UUID of the signed-in user. Token and API key authentication set
 * `request.user` to an `AuthenticatedUser`; the OAuth callbacks set it to the
 * user entity itself.
 */
export const extractUserUuid = (request: Request): string | undefined => {
    const rawUser: unknown = (request as { user?: unknown }).user;
    if (typeof rawUser !== 'object' || rawUser === null) return undefined;
    const nested: unknown = (rawUser as { user?: unknown }).user;
    if (typeof nested === 'object' && nested !== null) {
        const uuid: unknown = (nested as { uuid?: unknown }).uuid;
        if (typeof uuid === 'string') return uuid;
    }
    const directUuid: unknown = (rawUser as { uuid?: unknown }).uuid;
    return typeof directUuid === 'string' ? directUuid : undefined;
};
