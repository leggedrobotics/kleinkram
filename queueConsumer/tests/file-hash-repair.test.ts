import { Readable } from 'node:stream';
import { FileCleanupQueueProcessorProvider } from '../src/fileCleanup/file-cleanup-queue-processor.provider';

// NestJS ships as ESM, which ts-jest cannot load.
jest.mock('@nestjs/common', () => ({
    Injectable: () => jest.fn(),
    Inject: () => jest.fn(),
}));
jest.mock('@nestjs/typeorm', () => ({ InjectRepository: () => jest.fn() }));
jest.mock('@nestjs/bullmq', () => ({ InjectQueue: () => jest.fn() }));
jest.mock('../src/logger', () => ({
    /* eslint-disable-next-line @typescript-eslint/naming-convention */
    __esModule: true,
    default: { warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const mission = { uuid: 'mission', project: { uuid: 'project' } };

const repairHashes = async (
    files: { uuid: string; storageUuid: string; mission: unknown }[],
    objects: Record<string, string>,
): Promise<unknown[]> => {
    const update = jest.fn().mockResolvedValue({ affected: 1 });
    const provider = new FileCleanupQueueProcessorProvider(
        {
            find: jest.fn().mockResolvedValue(files),
            manager: { update },
        } as never,
        {} as never,
        {
            getFileStream: (name: string) =>
                name in objects
                    ? Promise.resolve(
                          Readable.from([Buffer.from(objects[name])]),
                      )
                    : Promise.reject(new Error('NoSuchKey')),
        } as never,
        {} as never,
    );
    await provider.fixFileHashes();
    return update.mock.calls.map(
        ([, where, values]: [unknown, { uuid: string }, { hash: string }]) => [
            where.uuid,
            values.hash,
        ],
    );
};

describe('File hash repair', () => {
    test('if the object of a file is missing, should still hash the other files', async () => {
        const stored = await repairHashes(
            [
                { uuid: 'a', storageUuid: 'missing', mission },
                { uuid: 'b', storageUuid: 'present', mission },
            ],
            { present: 'hello' },
        );

        expect(stored).toEqual([['present', 'XUFAKrxLKna5cZ2REBfFkg==']]);
    });

    test('if the mission of a file was deleted, should skip the file', async () => {
        const stored = await repairHashes(
            [
                { uuid: 'a', storageUuid: 'orphan', mission: null },
                { uuid: 'b', storageUuid: 'present', mission },
            ],
            { orphan: 'x', present: 'hello' },
        );

        expect(stored).toEqual([['present', 'XUFAKrxLKna5cZ2REBfFkg==']]);
    });
});
