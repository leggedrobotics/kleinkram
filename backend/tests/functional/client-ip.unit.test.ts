import { clientIp } from '@/routing/client-ip';
import { trustProxy } from '@kleinkram/backend-common/environment';
import express from 'express';
import type { AddressInfo } from 'node:net';

/** Starts an Express app with `trust proxy` from `TRUST_PROXY` and returns the address it reports. */
const ipBehind = async (
    trustProxyValue: string | undefined,
    forwardedFor?: string,
): Promise<string | null> => {
    const app = express();
    app.set('trust proxy', trustProxy(trustProxyValue));
    app.get('/', (request, response) => {
        response.json({ ip: clientIp(request) });
    });
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    try {
        const { port } = server.address() as AddressInfo;
        const response = await fetch(`http://127.0.0.1:${String(port)}/`, {
            headers:
                forwardedFor === undefined
                    ? {}
                    : // eslint-disable-next-line @typescript-eslint/naming-convention
                      { 'X-Forwarded-For': forwardedFor },
        });
        const body = (await response.json()) as { ip: string | null };
        return body.ip;
    } finally {
        server.close();
    }
};

describe('Client address behind a reverse proxy', () => {
    test('if TRUST_PROXY is unset, should use the address of the connection', async () => {
        expect(await ipBehind(undefined, '203.0.113.9')).toBe('127.0.0.1');
    });

    test('if TRUST_PROXY is 1, should use the address the proxy appended', async () => {
        // the proxy appends the address it saw; anything before it came from
        // the client and is ignored
        expect(await ipBehind('1', '198.51.100.1, 203.0.113.9')).toBe(
            '203.0.113.9',
        );
    });

    test('if TRUST_PROXY names the proxy subnet, should skip only trusted hops', async () => {
        expect(
            await ipBehind('loopback, 10.0.0.0/8', '203.0.113.9, 10.0.1.5'),
        ).toBe('203.0.113.9');
    });

    test('should refuse TRUST_PROXY=true', () => {
        expect(() => trustProxy('true')).toThrow(/TRUST_PROXY/);
    });

    test('should read an unset, false or numeric TRUST_PROXY', () => {
        expect(trustProxy(undefined)).toBe(false);
        expect(trustProxy('false')).toBe(false);
        expect(trustProxy(' 2 ')).toBe(2);
        expect(trustProxy('10.0.0.0/8')).toBe('10.0.0.0/8');
    });

    test('should report an IPv4 client on a dual-stack socket without the IPv6 prefix', () => {
        expect(clientIp({ ip: '::ffff:192.0.2.1' })).toBe('192.0.2.1');
        expect(clientIp({ ip: '2001:db8::1' })).toBe('2001:db8::1');
        expect(clientIp({ ip: undefined })).toBeNull();
    });

    test('if a trusted proxy forwards an entry that is not an address, should report none', async () => {
        expect(await ipBehind('1', '=cmd()|1')).toBeNull();
        expect(clientIp({ ip: 'not-an-ip' })).toBeNull();
    });

    test('should keep the zone of an IPv6 address', () => {
        expect(clientIp({ ip: 'fe80::1%eth0' })).toBe('fe80::1%eth0');
    });
});
