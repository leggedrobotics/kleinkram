import logger from '@/logger';
import { GlobalErrorFilter } from '@/routing/filters/global-error-filter';
import {
    ArgumentsHost,
    ConflictException,
    HttpException,
    UnprocessableEntityException,
} from '@nestjs/common';

jest.mock('@/logger', () => ({ warn: jest.fn(), error: jest.fn() }));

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
    exception: HttpException,
    request: TestRequest = UPLOAD_REQUEST,
) {
    const response = {
        header: jest.fn(),
        status: jest.fn().mockReturnThis(),
        json: jest.fn(),
    };
    const host = {
        switchToHttp: () => ({
            getResponse: () => response,
            getRequest: () => ({ user: { uuid: 'user-1' }, ...request }),
        }),
    } as unknown as ArgumentsHost;
    new GlobalErrorFilter().catch(exception, host);
    return response;
}

describe('GlobalErrorFilter structured errors', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    test('logs an upload conflict once and preserves file errors', () => {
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
        });
    });

    test('returns field validation errors without a conflict warning', () => {
        const body = { message: 'Invalid metadata', errors: ['date'] };
        const response = respond(new UnprocessableEntityException(body));

        expect(logger.warn).not.toHaveBeenCalled();
        expect(response.status).toHaveBeenCalledWith(422);
        expect(response.json).toHaveBeenCalledWith({
            statusCode: 422,
            ...body,
        });
    });

    test('should log a refused request once as a warning with the requested path', () => {
        // a middleware sees the url relative to its mount point
        const response = respond(
            new HttpException(
                'Client version undefined is not supported.',
                426,
            ),
            { method: 'GET', url: '/', originalUrl: '/.git/config' },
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
