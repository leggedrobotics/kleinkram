import {
    sendUnaryData,
    Server,
    ServerCredentials,
    ServerUnaryCall,
    ServiceDefinition,
    status,
} from '@grpc/grpc-js';
import { filerGrpcAddress } from '@kleinkram/backend-common/modules/storage/seaweedfs-filer';
import {
    capacityFromStatistics,
    StorageMetricsService,
} from '@kleinkram/backend-common/modules/storage/storage-metrics.service';

const GIB = 1024 * 1024 * 1024;

/** Encodes an unsigned integer as a protobuf varint. */
function varint(value: number): number[] {
    const bytes: number[] = [];
    let rest = BigInt(value);
    while (rest >= 0x80n) {
        bytes.push(Number((rest & 0x7fn) | 0x80n));
        rest >>= 7n;
    }
    bytes.push(Number(rest));
    return bytes;
}

/** A `filer_pb.StatisticsResponse` as SeaweedFS puts it on the wire. */
function statisticsResponse(totalSize: number, usedSize: number): Buffer {
    // A field tag is the field number shifted by three; wire type 0 is a varint.
    return Buffer.from([
        4 << 3,
        ...varint(totalSize),
        5 << 3,
        ...varint(usedSize),
    ]);
}

const FILER_SERVICE: ServiceDefinition = {
    Statistics: {
        path: '/filer_pb.SeaweedFiler/Statistics',
        requestStream: false,
        responseStream: false,
        requestSerialize: (value: Buffer) => value,
        requestDeserialize: (bytes: Buffer) => bytes,
        responseSerialize: (value: Buffer) => value,
        responseDeserialize: (bytes: Buffer) => bytes,
    },
};

describe('SeaweedFS Storage Statistics', () => {
    describe('capacityFromStatistics', () => {
        it('should report the used and total size of SeaweedFS', () => {
            expect(
                capacityFromStatistics({
                    totalSize: 85 * GIB,
                    usedSize: 17 * GIB,
                }),
            ).toEqual({
                usedBytes: 17 * GIB,
                totalBytes: 85 * GIB,
                usedInodes: 0,
                totalInodes: 0,
            });
        });

        it('if the volumes hold more than their slots, should report the capacity as full', () => {
            expect(
                capacityFromStatistics({
                    totalSize: 85 * GIB,
                    usedSize: 90 * GIB,
                }),
            ).toMatchObject({ usedBytes: 90 * GIB, totalBytes: 90 * GIB });
        });
    });

    describe('filerGrpcAddress', () => {
        const originalFiler = process.env.S3_FILER_ENDPOINT;
        const originalInternal = process.env.S3_ENDPOINT_INTERNAL;

        afterEach(() => {
            if (originalFiler === undefined) {
                delete process.env.S3_FILER_ENDPOINT;
            } else {
                process.env.S3_FILER_ENDPOINT = originalFiler;
            }
            if (originalInternal === undefined) {
                delete process.env.S3_ENDPOINT_INTERNAL;
            } else {
                process.env.S3_ENDPOINT_INTERNAL = originalInternal;
            }
        });

        it('if no filer is configured, should use the gRPC port of the filer next to the S3 gateway', () => {
            delete process.env.S3_FILER_ENDPOINT;
            process.env.S3_ENDPOINT_INTERNAL = 'seaweedfs:9000';

            expect(filerGrpcAddress()).toBe('seaweedfs:18888');
        });

        it('if a filer is configured, should add 10000 to its port', () => {
            process.env.S3_FILER_ENDPOINT = 'filer.example:8889';

            expect(filerGrpcAddress()).toBe('filer.example:18889');
        });
    });

    describe('StorageMetricsService', () => {
        const originalFiler = process.env.S3_FILER_ENDPOINT;
        let server: Server;
        let port: number;
        let response: Buffer;
        let failing: boolean;
        let calls: number;

        /** A service whose clock the test sets. */
        class ClockedStorageMetricsService extends StorageMetricsService {
            time = 0;

            protected override now(): number {
                return this.time;
            }
        }

        /** Resolves once the filer has answered `count` calls in total. */
        async function untilCalls(count: number): Promise<void> {
            while (calls < count) {
                await new Promise((resolve) => setImmediate(resolve));
            }
            // Let the answer of the last call reach the service.
            await new Promise((resolve) => setTimeout(resolve, 20));
        }

        beforeAll(async () => {
            server = new Server();
            server.addService(FILER_SERVICE, {
                Statistics: (
                    _call: ServerUnaryCall<Buffer, Buffer>,
                    callback: sendUnaryData<Buffer>,
                ) => {
                    calls += 1;
                    if (failing) {
                        callback({
                            code: status.UNAVAILABLE,
                            details: 'filer down',
                        });
                        return;
                    }
                    callback(null, response);
                },
            });
            port = await new Promise<number>((resolve, reject) => {
                server.bindAsync(
                    '127.0.0.1:0',
                    ServerCredentials.createInsecure(),
                    (error, boundPort) => {
                        if (error) reject(error);
                        else resolve(boundPort);
                    },
                );
            });
            process.env.S3_FILER_ENDPOINT = `127.0.0.1:${(port - 10_000).toString()}`;
        });

        beforeEach(() => {
            response = statisticsResponse(48 * 1024 * GIB, 3 * 1024 * GIB);
            failing = false;
            calls = 0;
        });

        afterAll(() => {
            server.forceShutdown();
            if (originalFiler === undefined) {
                delete process.env.S3_FILER_ENDPOINT;
            } else {
                process.env.S3_FILER_ENDPOINT = originalFiler;
            }
        });

        it('should read the capacity from the Statistics call of the filer', async () => {
            await expect(
                new StorageMetricsService().getSystemMetrics(),
            ).resolves.toEqual({
                usedBytes: 3 * 1024 * GIB,
                totalBytes: 48 * 1024 * GIB,
                usedInodes: 0,
                totalInodes: 0,
            });
        });

        it('if the filer answers with an error, should throw', async () => {
            response = Buffer.from([0xff]);

            await expect(
                new StorageMetricsService().getSystemMetrics(),
            ).rejects.toThrow('Failed to fetch storage metrics');
        });

        it('should reuse the figures within 20 s', async () => {
            const service = new ClockedStorageMetricsService();
            await service.getSystemMetrics();

            service.time = 19_999;
            await service.getSystemMetrics();

            expect(calls).toBe(1);
        });

        it('if several callers ask at once, should make one call', async () => {
            const service = new ClockedStorageMetricsService();

            const answers = await Promise.all([
                service.getSystemMetrics(),
                service.getSystemMetrics(),
                service.getSystemMetrics(),
            ]);

            expect(calls).toBe(1);
            expect(new Set(answers.map((a) => a.usedBytes)).size).toBe(1);
        });

        it('if the figures are older than 20 s, should answer from them and refresh in the background', async () => {
            const service = new ClockedStorageMetricsService();
            await service.getSystemMetrics();
            response = statisticsResponse(48 * 1024 * GIB, 4 * 1024 * GIB);

            service.time = 20_000;
            await expect(service.getSystemMetrics()).resolves.toMatchObject({
                usedBytes: 3 * 1024 * GIB,
            });
            await untilCalls(2);

            await expect(service.getSystemMetrics()).resolves.toMatchObject({
                usedBytes: 4 * 1024 * GIB,
            });
            expect(calls).toBe(2);
        });

        it('if a refresh fails, should keep the last figures', async () => {
            const service = new ClockedStorageMetricsService();
            await service.getSystemMetrics();
            failing = true;

            service.time = 20_000;
            await service.getSystemMetrics();
            await untilCalls(2);

            service.time = 4 * 60_000;
            await expect(service.getSystemMetrics()).resolves.toMatchObject({
                usedBytes: 3 * 1024 * GIB,
            });
            // the background refresh must not answer into the next test
            await untilCalls(3);
        });

        it('if the filer cannot be reached and there are no figures, should not call it again within 30 s', async () => {
            const service = new ClockedStorageMetricsService();
            failing = true;
            await expect(service.getSystemMetrics()).rejects.toThrow(
                'Failed to fetch storage metrics',
            );

            service.time = 29_999;
            await expect(service.getSystemMetrics()).rejects.toThrow(
                'Failed to fetch storage metrics',
            );

            expect(calls).toBe(1);
        });

        it('if 30 s have passed since a failed call, should call the filer again', async () => {
            const service = new ClockedStorageMetricsService();
            failing = true;
            await expect(service.getSystemMetrics()).rejects.toThrow(
                'Failed to fetch storage metrics',
            );
            failing = false;

            service.time = 30_000;
            await expect(service.getSystemMetrics()).resolves.toMatchObject({
                usedBytes: 3 * 1024 * GIB,
            });
            expect(calls).toBe(2);
        });

        it('if the last figures are older than 5 minutes, should throw', async () => {
            const service = new ClockedStorageMetricsService();
            await service.getSystemMetrics();
            failing = true;

            service.time = 5 * 60_000;
            await expect(service.getSystemMetrics()).rejects.toThrow(
                'Failed to fetch storage metrics',
            );
        });
    });
});
