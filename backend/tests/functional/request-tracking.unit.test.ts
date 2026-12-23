import logger from '@/logger';
import {
    requestTracking,
    sanitizeRequestPath,
} from '@/routing/middlewares/request-tracking';
import { currentRequestId } from '@/routing/request-id';
import { trace, TraceFlags } from '@opentelemetry/api';
import type { Request, Response } from 'express';
import { EventEmitter } from 'node:events';

jest.mock('@/logger', () => ({ info: jest.fn() }));

const HEX_32 = /^[0-9a-f]{32}$/;

interface FakeResponse extends EventEmitter {
    locals: Record<string, unknown>;
    statusCode: number;
    writableEnded: boolean;
    setHeader: jest.Mock;
}

function fakeResponse(): FakeResponse {
    // an express response is an EventEmitter
    // eslint-disable-next-line unicorn/prefer-event-target
    return Object.assign(new EventEmitter(), {
        locals: {},
        statusCode: 200,
        writableEnded: true,
        setHeader: jest.fn(),
    });
}

function fakeRequest(overrides: Record<string, unknown> = {}) {
    return {
        method: 'GET',
        originalUrl: '/files/123',
        url: '/files/123',
        baseUrl: '',
        ...overrides,
    } as unknown as Request;
}

function run(
    request: Request,
    response: FakeResponse,
    next: () => void = jest.fn(),
): void {
    requestTracking(request, response as unknown as Response, next);
}

function accessLogFields(): Record<string, unknown> {
    const calls = (logger.info as jest.Mock).mock.calls as [
        string,
        Record<string, unknown>,
    ][];
    expect(calls).toHaveLength(1);
    return calls[0]?.[1] ?? {};
}

describe('Request Tracking Middleware', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    test('should set X-Request-Id to the trace ID of the active span', () => {
        const traceId = '4bf92f3577b34da6a3ce929d0e0e4736';
        const span = trace.wrapSpanContext({
            traceId,
            spanId: '00f067aa0ba902b7',
            traceFlags: TraceFlags.NONE,
        });
        // the HTTP instrumentation makes the server span active before
        // express runs any middleware
        jest.spyOn(trace, 'getSpan').mockReturnValue(span);
        const response = fakeResponse();

        run(fakeRequest(), response);

        expect(response.setHeader).toHaveBeenCalledWith(
            'X-Request-Id',
            traceId,
        );
        expect(response.locals.requestId).toBe(traceId);
    });

    test('if no span is active, should generate a 32-hex request ID', () => {
        const response = fakeResponse();
        run(fakeRequest(), response);

        const [[, requestId]] = response.setHeader.mock.calls as [
            string,
            string,
        ][];
        expect(requestId).toMatch(HEX_32);
    });

    test('should make the request ID available to the rest of the request', () => {
        const response = fakeResponse();
        let seen: string | undefined;
        run(fakeRequest(), response, () => {
            seen = currentRequestId();
        });

        expect(seen).toBe(response.locals.requestId);
    });

    test('should log method, route, path, status, duration and user once the response closed', () => {
        const request = fakeRequest({
            method: 'POST',
            originalUrl: '/files/123/rename',
            baseUrl: '/files',
            route: { path: '/:uuid/rename' },
            user: { user: { uuid: 'user-1' } },
        });
        const response = fakeResponse();
        run(request, response);
        expect(logger.info).not.toHaveBeenCalled();

        response.statusCode = 404;
        response.emit('close');

        const fields = accessLogFields();
        /* eslint-disable @typescript-eslint/naming-convention -- Loki field names */
        expect(fields).toMatchObject({
            trace_id: response.locals.requestId,
            method: 'POST',
            path: '/files/123/rename',
            route: '/files/:uuid/rename',
            status: 404,
            user_uuid: 'user-1',
        });
        /* eslint-enable @typescript-eslint/naming-convention */
        expect(typeof fields.duration_ms).toBe('number');
        expect(fields).not.toHaveProperty('aborted');
    });

    test('should log the user of an OAuth callback', () => {
        const response = fakeResponse();
        run(fakeRequest({ user: { uuid: 'user-2' } }), response);
        response.emit('close');

        expect(accessLogFields().user_uuid).toBe('user-2');
    });

    test('should strip the query string and mask download tokens in the log', () => {
        const response = fakeResponse();
        run(
            fakeRequest({
                originalUrl: '/download/secret-token/run.mcap?signature=abc',
            }),
            response,
        );
        response.emit('close');

        expect(accessLogFields().path).toBe('/download/***/run.mcap');
        expect(sanitizeRequestPath('/auth/callback?code=x&state=y')).toBe(
            '/auth/callback',
        );
    });

    test.each([
        ['/metrics', 'GET'],
        ['/api/health', 'GET'],
        ['/files/123', 'OPTIONS'],
    ])('should not log %s %s', (path, method) => {
        const response = fakeResponse();
        run(fakeRequest({ originalUrl: path, method }), response);
        response.emit('close');

        expect(logger.info).not.toHaveBeenCalled();
        expect(response.setHeader).toHaveBeenCalledWith(
            'X-Request-Id',
            expect.stringMatching(HEX_32),
        );
    });

    test('if the connection closes before the response ended, should mark the request as aborted', () => {
        const response = fakeResponse();
        response.writableEnded = false;
        run(fakeRequest(), response);
        response.emit('close');

        expect(accessLogFields().aborted).toBe(true);
    });
});
