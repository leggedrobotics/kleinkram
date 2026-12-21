/* eslint-disable @typescript-eslint/naming-convention -- HTTP header names */
import { isUntrustedCrossOriginRequest } from '@/routing/middlewares/cross-origin-protection-middleware.service';

jest.mock('@/logger', () => ({ warn: jest.fn() }));

const trusted = new Set([
    'https://datasets.example.com',
    'https://api.datasets.example.com',
]);

const blocked = (
    method: string,
    headers: Record<string, string> = {},
): boolean => isUntrustedCrossOriginRequest({ method, headers }, trusted);

describe('Cross-origin request protection', () => {
    test('should allow safe methods from any origin', () => {
        for (const method of ['GET', 'HEAD', 'OPTIONS']) {
            expect(
                blocked(method, {
                    origin: 'https://evil.example.com',
                    'sec-fetch-site': 'same-site',
                }),
            ).toBe(false);
        }
    });

    test('should allow a write from the web app on a sibling subdomain', () => {
        expect(
            blocked('POST', {
                origin: 'https://datasets.example.com',
                'sec-fetch-site': 'same-site',
            }),
        ).toBe(false);
    });

    test('should block a write from another subdomain of the same site', () => {
        expect(
            blocked('POST', {
                origin: 'https://wiki.example.com',
                'sec-fetch-site': 'same-site',
            }),
        ).toBe(true);
    });

    test('should block a cross-site form post', () => {
        expect(
            blocked('POST', {
                origin: 'https://attacker.test',
                'sec-fetch-site': 'cross-site',
            }),
        ).toBe(true);
    });

    test('should allow same-origin and user-initiated requests', () => {
        expect(blocked('DELETE', { 'sec-fetch-site': 'same-origin' })).toBe(
            false,
        );
        expect(blocked('POST', { 'sec-fetch-site': 'none' })).toBe(false);
    });

    test('should allow clients that send neither Origin nor Sec-Fetch-Site', () => {
        expect(blocked('POST')).toBe(false);
        expect(blocked('PATCH', { 'user-agent': 'python-httpx/0.28' })).toBe(
            false,
        );
    });

    test('if Sec-Fetch-Site is missing, should decide by Origin', () => {
        expect(blocked('PUT', { origin: 'https://datasets.example.com' })).toBe(
            false,
        );
        expect(blocked('PUT', { origin: 'https://attacker.test' })).toBe(true);
    });

    test('should block Origin null', () => {
        expect(blocked('POST', { origin: 'null' })).toBe(true);
    });

    test('if a cross-site request has no Origin, should block it', () => {
        expect(blocked('POST', { 'sec-fetch-site': 'cross-site' })).toBe(true);
    });

    test('should compare origins exactly', () => {
        expect(
            blocked('POST', {
                origin: 'https://datasets.example.com.attacker.test',
            }),
        ).toBe(true);
        expect(
            // eslint-disable-next-line unicorn/prefer-https -- a downgraded scheme is another origin
            blocked('POST', { origin: 'http://datasets.example.com' }),
        ).toBe(true);
    });
});
