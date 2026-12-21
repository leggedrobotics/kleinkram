import { DEFAULT_URL } from '../auth/utilities';
import { HeaderCreator } from '../utils/api-calls';

const HEX_32 = /^[0-9a-f]{32}$/;
const FRONTEND_ORIGIN = process.env.FRONTEND_URL ?? 'http://localhost:8003';

const exposedHeaders = (response: Response): string[] =>
    (response.headers.get('access-control-expose-headers') ?? '')
        .split(',')
        .map((name) => name.trim().toLowerCase());

describe('Request ID', () => {
    test('should return a 32-hex X-Request-Id on a successful response', async () => {
        const response = await fetch(`${DEFAULT_URL}/api/health`);

        expect(response.status).toBe(200);
        expect(response.headers.get('x-request-id')).toMatch(HEX_32);
    });

    test('should give every request an ID of its own', async () => {
        const first = await fetch(`${DEFAULT_URL}/api/health`);
        const second = await fetch(`${DEFAULT_URL}/api/health`);

        expect(first.headers.get('x-request-id')).not.toBe(
            second.headers.get('x-request-id'),
        );
    });

    test.each([
        ['401', () => new HeaderCreator().getHeaders(), 401],
        ['426', () => new Headers(), 426],
    ])(
        'should return the same request ID in the header and the body of a %s',
        async (_name, headers, status) => {
            const response = await fetch(`${DEFAULT_URL}/projects`, {
                headers: headers(),
            });
            const body = (await response.json()) as { requestId?: string };

            expect(response.status).toBe(status);
            expect(response.headers.get('x-request-id')).toMatch(HEX_32);
            expect(body.requestId).toBe(response.headers.get('x-request-id'));
        },
    );

    test('should expose the request ID and the version headers to the frontend', async () => {
        const headers = new HeaderCreator().getHeaders();
        headers.set('Origin', FRONTEND_ORIGIN);
        const success = await fetch(`${DEFAULT_URL}/api/health`, { headers });
        const failure = await fetch(`${DEFAULT_URL}/projects`, { headers });

        for (const response of [success, failure]) {
            expect(exposedHeaders(response)).toEqual(
                expect.arrayContaining([
                    'x-request-id',
                    'kleinkram-version',
                    'date',
                    'retry-after',
                ]),
            );
        }
    });
});
