import { DEFAULT_URL } from '../auth/utilities';
import { HeaderCreator } from '../utils/api-calls';

const HEX_32 = /^[0-9a-f]{32}$/;
const FRONTEND_ORIGIN = process.env.FRONTEND_URL ?? 'http://localhost:8003';
const FOXGLOVE_ORIGIN = 'https://app.foxglove.dev';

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
        [
            '426',
            () => new Headers({ 'kleinkram-client-version': '0.1.0' }),
            426,
        ],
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
                    'kleinkram-min-client-version',
                    'date',
                    'retry-after',
                ]),
            );
        }
    });

    test('should return the request ID in the body of a failed token refresh', async () => {
        const response = await fetch(`${DEFAULT_URL}/auth/refresh-token`, {
            method: 'POST',
            headers: new HeaderCreator().getHeaders(),
        });
        const body = (await response.json()) as { requestId?: string };

        expect(response.status).toBe(401);
        expect(body.requestId).toBe(response.headers.get('x-request-id'));
    });

    test('should expose only the request ID to Foxglove', async () => {
        const response = await fetch(
            `${DEFAULT_URL}/integrations/foxglove/00000000-0000-4000-8000-000000000000/file.mcap`,
            { headers: { Origin: FOXGLOVE_ORIGIN } },
        );

        expect(response.headers.get('access-control-allow-origin')).toBe(
            FOXGLOVE_ORIGIN,
        );
        expect(response.headers.get('x-request-id')).toMatch(HEX_32);
        expect(exposedHeaders(response)).toEqual(['x-request-id']);
    });

    test('if the JSON body cannot be parsed, should still answer with CORS headers and a request ID', async () => {
        const headers = new HeaderCreator().getHeaders();
        headers.set('Origin', FRONTEND_ORIGIN);
        headers.set('Content-Type', 'application/json');
        const response = await fetch(`${DEFAULT_URL}/projects`, {
            method: 'POST',
            headers,
            body: '{"name": ',
        });

        expect(response.status).toBe(400);
        expect(response.headers.get('access-control-allow-origin')).toBe(
            FRONTEND_ORIGIN,
        );
        expect(response.headers.get('x-request-id')).toMatch(HEX_32);
        expect(exposedHeaders(response)).toContain('x-request-id');
    });
});
