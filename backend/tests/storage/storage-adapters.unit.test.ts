import {
    CopyObjectCommand,
    DeleteObjectCommand,
    HeadObjectCommand,
    NotFound,
} from '@aws-sdk/client-s3';
import { S3CompatibleAdapter } from '@kleinkram/backend-common/modules/storage/s3-compatible-adapter';
import { SeaweedFsAdapter } from '@kleinkram/backend-common/modules/storage/seaweedfs-adapter';
import { StorageAuthService } from '@kleinkram/backend-common/modules/storage/storage-auth.service';
import { S3ClientContainer } from '@kleinkram/backend-common/modules/storage/storage-config.factory';
import { StorageMetricsService } from '@kleinkram/backend-common/modules/storage/storage-metrics.service';

/** An S3 client over a bucket that holds `objects`; records what is sent. */
const fakeClients = (
    objects: Set<string>,
): { clients: S3ClientContainer; sent: string[] } => {
    const sent: string[] = [];
    const send = jest.fn((command: unknown) => {
        if (command instanceof HeadObjectCommand) {
            const key = command.input.Key ?? '';
            if (!objects.has(key)) {
                return Promise.reject(
                    new NotFound({ message: 'NotFound', $metadata: {} }),
                );
            }
            return Promise.resolve({ ContentLength: 1 });
        }
        if (command instanceof CopyObjectCommand) {
            sent.push('copy');
            objects.add(command.input.Key ?? '');
        }
        if (command instanceof DeleteObjectCommand) {
            sent.push('delete');
            objects.delete(command.input.Key ?? '');
        }
        return Promise.resolve({});
    });
    const client = { send } as unknown as S3ClientContainer['internal'];
    return { clients: { internal: client, external: client }, sent };
};

const auth = {} as StorageAuthService;

describe('Storage Adapters', () => {
    afterEach(() => {
        jest.restoreAllMocks();
    });

    describe('S3CompatibleAdapter', () => {
        it('should move an object by copying and deleting it', async () => {
            const objects = new Set(['upload']);
            const { clients, sent } = fakeClients(objects);
            const adapter = new S3CompatibleAdapter('data', clients, auth);

            await adapter.moveFile('upload', 'version');

            expect(sent).toEqual(['copy', 'delete']);
            expect([...objects]).toEqual(['version']);
        });

        it('should report no capacity of its own', async () => {
            const { clients } = fakeClients(new Set());
            const adapter = new S3CompatibleAdapter('data', clients, auth);

            await expect(adapter.capacity()).resolves.toBeNull();
        });
    });

    describe('SeaweedFsAdapter', () => {
        const metrics = {
            getSystemMetrics: jest.fn().mockResolvedValue({
                usedBytes: 1,
                totalBytes: 2,
                usedInodes: 0,
                totalInodes: 0,
            }),
        } as unknown as StorageMetricsService;

        it('if the filer renames the object, should not copy it', async () => {
            const objects = new Set(['upload']);
            const { clients, sent } = fakeClients(objects);
            const fetchMock = jest
                .spyOn(globalThis, 'fetch')
                .mockImplementation(() => {
                    objects.delete('upload');
                    objects.add('version');
                    return Promise.resolve(new Response(null, { status: 200 }));
                });
            const adapter = new SeaweedFsAdapter(
                'data',
                clients,
                auth,
                metrics,
            );

            await adapter.moveFile('upload', 'version');

            expect(fetchMock).toHaveBeenCalledTimes(1);
            expect(sent).toEqual([]);
            expect([...objects]).toEqual(['version']);
        });

        it('if the filer fails, should copy and delete the object instead', async () => {
            const objects = new Set(['upload']);
            const { clients, sent } = fakeClients(objects);
            jest.spyOn(globalThis, 'fetch').mockResolvedValue(
                new Response(null, { status: 500 }),
            );
            const adapter = new SeaweedFsAdapter(
                'data',
                clients,
                auth,
                metrics,
            );

            await adapter.moveFile('upload', 'version');

            expect(sent).toEqual(['copy', 'delete']);
            expect([...objects]).toEqual(['version']);
        });

        it('should report the capacity of SeaweedFS', async () => {
            const { clients } = fakeClients(new Set());
            const adapter = new SeaweedFsAdapter(
                'data',
                clients,
                auth,
                metrics,
            );

            await expect(adapter.capacity()).resolves.toMatchObject({
                usedBytes: 1,
                totalBytes: 2,
            });
        });
    });
});
