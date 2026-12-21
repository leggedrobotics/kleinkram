import { MIN_CLIENT_VERSION } from '@/routing/client-version';
import { VersionCheckerMiddlewareService } from '@/routing/middlewares/version-checker-middleware.service';
import { HttpException } from '@nestjs/common';
import { Request, Response } from 'express';

jest.mock('@/logger', () => ({ debug: jest.fn() }));

/** Runs the middleware; returns the status it rejected with, or 'next'. */
const check = (clientVersion?: string): number | 'next' => {
    const request = {
        headers:
            clientVersion === undefined
                ? {}
                : { 'kleinkram-client-version': clientVersion },
        originalUrl: '/files',
    } as unknown as Request;
    const response = { header: jest.fn() } as unknown as Response;
    let result: number | 'next' = 'next';
    try {
        new VersionCheckerMiddlewareService().use(request, response, () => {
            result = 'next';
        });
    } catch (error) {
        result = (error as HttpException).getStatus();
    }
    return result;
};

describe('Client version check', () => {
    test('if the request names no version, should let it through', () => {
        expect(check()).toBe('next');
    });

    test('should accept the minimum version and newer ones', () => {
        expect(check(MIN_CLIENT_VERSION)).toBe('next');
        expect(check('99.0.0')).toBe('next');
        expect(check(`${MIN_CLIENT_VERSION}.dev`)).toBe('next');
    });

    test('should reject a version below the minimum with 426', () => {
        expect(check('0.1.0')).toBe(426);
    });

    test('should reject a version that is not semver with 426', () => {
        expect(check('latest')).toBe(426);
        expect(check('')).toBe(426);
    });
});
