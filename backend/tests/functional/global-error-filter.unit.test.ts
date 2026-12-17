import logger from '@/logger';
import { GlobalErrorFilter } from '@/routing/filters/global-error-filter';
import {
    ArgumentsHost,
    ConflictException,
    HttpException,
    UnprocessableEntityException,
} from '@nestjs/common';

jest.mock('@/logger', () => ({ warn: jest.fn() }));

function respond(exception: HttpException) {
    const response = {
        header: jest.fn(),
        status: jest.fn().mockReturnThis(),
        json: jest.fn(),
    };
    const host = {
        switchToHttp: () => ({
            getResponse: () => response,
            getRequest: () => ({
                user: { uuid: 'user-1' },
                method: 'POST',
                url: '/files/upload',
            }),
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
});
