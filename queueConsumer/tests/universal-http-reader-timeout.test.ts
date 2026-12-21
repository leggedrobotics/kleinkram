import { UniversalHttpReader } from '@kleinkram/shared';
import http from 'node:http';
import { AddressInfo } from 'node:net';

const SIZE = 1024;

describe('Universal HTTP reader', () => {
    let server: http.Server;
    let url: string;
    let ranges: string[];

    beforeEach(async () => {
        ranges = [];
        // Answers the size probe, then stalls every other request like an
        // overloaded storage backend.
        server = http.createServer((request, response) => {
            const range = request.headers.range ?? '';
            ranges.push(range);
            if (range === 'bytes=0-0') {
                response.setHeader(
                    'Content-Range',
                    `bytes 0-0/${String(SIZE)}`,
                );
                response.writeHead(206);
                response.end(Buffer.alloc(1));
            }
        });
        await new Promise<void>((resolve) => {
            server.listen(0, '127.0.0.1', resolve);
        });
        url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/file.mcap`;
    });

    afterEach(async () => {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
    });

    it('if its signal times out, should reject pending reads with a timeout and not retry them', async () => {
        // The timeout starts after the size probe, so a slow runner cannot
        // abort the probe itself.
        const controller = new AbortController();
        const reader = new UniversalHttpReader(
            url,
            {},
            { signal: controller.signal },
        );
        await reader.init();
        setTimeout(() => {
            controller.abort(
                new DOMException('The operation timed out', 'TimeoutError'),
            );
        }, 200);

        await expect(reader.readExact(100n, 50n)).rejects.toMatchObject({
            name: 'TimeoutError',
        });
        expect(ranges).toEqual(['bytes=0-0', 'bytes=100-149']);
    });

    it('if it has no signal, should keep waiting for storage', async () => {
        const reader = new UniversalHttpReader(url);
        await reader.init();

        const outcome = await Promise.race([
            reader.readExact(100n, 50n).then(() => 'read'),
            new Promise((resolve) => setTimeout(resolve, 300, 'waiting')),
        ]);

        expect(outcome).toBe('waiting');
    });
});
