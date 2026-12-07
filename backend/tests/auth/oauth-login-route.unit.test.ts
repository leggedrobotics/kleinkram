import { parseLoginRoute } from '@/services/oauth-login-state.service';

const NONCE = 'Zm9vYmFyYmF6cXV4LW5vbmNlLXZhbHVl';

describe('OAuth Login Route', () => {
    test('should route `cli-port-<port>` to that local port', () => {
        expect(parseLoginRoute('cli-port-8000')).toEqual({
            kind: 'cli-port',
            port: 8000,
        });
    });

    test('should keep the value the CLI chose for its callback', () => {
        expect(parseLoginRoute('cli-port-8000', NONCE)).toEqual({
            kind: 'cli-port',
            port: 8000,
            nonce: NONCE,
        });
    });

    test.each([['short'], ['has&query=1'], [['an', 'array']], [42]])(
        'if the value the CLI chose is %p, should route to the port without it',
        (nonce: unknown) => {
            expect(parseLoginRoute('cli-port-8000', nonce)).toEqual({
                kind: 'cli-port',
                port: 8000,
            });
        },
    );

    test('should ignore the value for logins that do not end at a local port', () => {
        expect(parseLoginRoute('cli-no-redirect', NONCE)).toEqual({
            kind: 'cli-no-redirect',
        });
        expect(parseLoginRoute(undefined, NONCE)).toEqual({ kind: 'web' });
    });
});
