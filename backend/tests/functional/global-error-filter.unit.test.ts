import logger from '@/logger';
import { GlobalErrorFilter } from '@/routing/filters/global-error-filter';
import { runWithRequestId } from '@/routing/request-id';
import { AuthFlowException } from '@/types/auth-flow-exception';
import {
    ArgumentsHost,
    BadRequestException,
    ConflictException,
    ForbiddenException,
    HttpException,
    NotFoundException,
    PayloadTooLargeException,
    ServiceUnavailableException,
    UnauthorizedException,
    UnprocessableEntityException,
} from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import { EntityNotFoundError } from 'typeorm';

jest.mock('@/logger', () => ({
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
}));

const REQUEST_ID = '4bf92f3577b34da6a3ce929d0e0e4736';

interface TestRequest {
    method: string;
    url: string;
    originalUrl: string;
}

const UPLOAD_REQUEST: TestRequest = {
    method: 'POST',
    url: '/files/upload',
    originalUrl: '/files/upload',
};

function respond(
    exception: Error,
    {
        user = { user: { uuid: 'user-1' } } as unknown,
        locals = { requestId: REQUEST_ID } as Record<string, unknown>,
        request = UPLOAD_REQUEST,
    } = {},
) {
    const response = {
        locals,
        header: jest.fn(),
        status: jest.fn().mockReturnThis(),
        json: jest.fn(),
        redirect: jest.fn(),
    };
    const host = {
        switchToHttp: () => ({
            getResponse: () => response,
            getRequest: () => ({ user, ...request }),
        }),
    } as unknown as ArgumentsHost;
    new GlobalErrorFilter().catch(exception, host);
    return response;
}

function serverError(): Error {
    return new TypeError('boom');
}

/** What the body parser throws for a body above its limit */
class PayloadTooLargeError extends Error {
    override name = 'PayloadTooLargeError';
}

function payloadTooLarge(): Error {
    return new PayloadTooLargeError('request entity too large');
}

describe('Global Error Filter', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    test('should log an upload conflict once and preserve file errors', () => {
        const errors = [{ filename: 'run.mcap', error: 'File already exists' }];
        const body = { message: 'Files already exist', errors };
        const response = respond(new ConflictException(body));

        expect(logger.warn).toHaveBeenCalledTimes(1);
        expect(logger.warn).toHaveBeenCalledWith(
            `ConflictException: user="user-1" endpoint="POST /files/upload" reason=${JSON.stringify(errors)}`,
        );
        expect(response.status).toHaveBeenCalledWith(409);
        expect(response.json).toHaveBeenCalledWith({
            statusCode: 409,
            ...body,
            requestId: REQUEST_ID,
        });
    });

    test('should log the user of an OAuth callback that conflicts', () => {
        respond(new ConflictException('taken'), {
            user: { uuid: 'user-2' },
        });

        expect(logger.warn).toHaveBeenCalledWith(
            expect.stringContaining('user="user-2"'),
        );
    });

    test('should return field validation errors without a conflict warning', () => {
        const body = { message: 'Invalid metadata', errors: ['date'] };
        const response = respond(new UnprocessableEntityException(body));

        expect(logger.warn).not.toHaveBeenCalled();
        expect(response.status).toHaveBeenCalledWith(422);
        expect(response.json).toHaveBeenCalledWith({
            statusCode: 422,
            ...body,
            requestId: REQUEST_ID,
        });
    });

    test.each([
        ['401', new UnauthorizedException(), 401],
        ['403', new ForbiddenException(), 403],
        ['429', new ThrottlerException(), 429],
        ['400 validation', new BadRequestException(['name is empty']), 400],
        ['400 plain', new BadRequestException(), 400],
        ['404', new NotFoundException('Mission not found'), 404],
        ['409', new ConflictException('taken'), 409],
        ['413', payloadTooLarge(), 413],
        [
            '426',
            new HttpException({ message: 'Upgrade', statusCode: 426 }, 426),
            426,
        ],
        ['400 entity not found', new EntityNotFoundError('File', {}), 400],
        ['500', serverError(), 500],
        ['503', new ServiceUnavailableException('Storage is down'), 503],
        ['413 exception', new PayloadTooLargeException(), 413],
    ])(
        'should add the request ID to a %s response',
        (_name, exception, status) => {
            const response = respond(exception);

            expect(response.status).toHaveBeenCalledWith(status);
            expect(response.json).toHaveBeenCalledWith(
                expect.objectContaining({
                    statusCode: status,
                    requestId: REQUEST_ID,
                }),
            );
        },
    );

    test('if the response has no request ID, should use the one of the running request', () => {
        const response = runWithRequestId('a'.repeat(32), () =>
            respond(serverError(), { locals: {} }),
        );

        expect(response.json).toHaveBeenCalledWith(
            expect.objectContaining({ requestId: 'a'.repeat(32) }),
        );
    });

    test('if there is no request ID at all, should leave it out of the body', () => {
        const response = respond(serverError(), { locals: {} });

        const [[body]] = response.json.mock.calls as [
            Record<string, unknown>,
        ][];
        expect(body).not.toHaveProperty('requestId');
    });

    test('should keep Retry-After on a 503', () => {
        const response = respond(new ServiceUnavailableException());

        expect(response.header).toHaveBeenCalledWith('Retry-After', '15');
    });

    test('should redirect a failed sign-in without a JSON body', () => {
        const response = respond(new AuthFlowException('denied'));

        expect(response.redirect).toHaveBeenCalled();
        expect(response.json).not.toHaveBeenCalled();
    });

    test('should leave Access-Control-Expose-Headers to the CORS setup', () => {
        for (const exception of [
            new ThrottlerException(),
            new ServiceUnavailableException(),
            serverError(),
        ]) {
            const response = respond(exception);
            expect(response.header).not.toHaveBeenCalledWith(
                'Access-Control-Expose-Headers',
                expect.anything(),
            );
        }
    });

    test('should log a refused request once as a warning with the requested path', () => {
        // a middleware sees the url relative to its mount point
        const response = respond(
            new HttpException(
                'Client version undefined is not supported.',
                426,
            ),
            {
                request: {
                    method: 'GET',
                    url: '/',
                    originalUrl: '/.git/config',
                },
            },
        );

        expect(logger.warn).toHaveBeenCalledTimes(1);
        expect(logger.warn).toHaveBeenCalledWith(
            'ClientError: endpoint="GET /.git/config" status=426 reason="Client version undefined is not supported."',
        );
        expect(logger.error).not.toHaveBeenCalled();
        expect(response.status).toHaveBeenCalledWith(426);
        expect(response.json).toHaveBeenCalledWith({
            statusCode: 426,
            message: 'Client version undefined is not supported.',
            requestId: REQUEST_ID,
        });
    });

    test('should log a server-side HttpException as an error', () => {
        const response = respond(new HttpException('Bad gateway', 502));

        expect(logger.warn).not.toHaveBeenCalled();
        expect(logger.error).toHaveBeenCalledWith(
            expect.stringContaining(
                'on endpoint /files/upload with method POST',
            ),
        );
        expect(response.status).toHaveBeenCalledWith(502);
    });
});
