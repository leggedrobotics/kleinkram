import { FileLifecycleService } from '@/services/file-lifecycle.service';
import { FileVersionEntity } from '@kleinkram/backend-common/entities/file/file-version.entity';
import { FileCopyJob } from '@kleinkram/backend-common/services/file-copy';
import { FileState } from '@kleinkram/shared';
import { In, IsNull } from 'typeorm';

const job = (name: string): FileCopyJob => ({
    copyUuid: `${name}-copy`,
    sourceUuid: name,
    sourceVersionUuid: `${name}-version`,
    actorUuid: 'actor',
});

/** Only the parts `queueCopies` uses. */
const setup = (add: (name: string, data: FileCopyJob) => Promise<unknown>) => {
    const update = jest.fn(() => Promise.resolve({ affected: 1 }));
    const service = Object.assign(
        Object.create(FileLifecycleService.prototype) as object,
        { fileCopyQueue: { add }, fileRepository: { manager: { update } } },
    ) as unknown as { queueCopies: (jobs: FileCopyJob[]) => Promise<void> };
    return { service, update };
};

describe('Queueing Copies', () => {
    test('should queue one job per copy with its own job id', async () => {
        const add = jest.fn(() => Promise.resolve());
        const { service, update } = setup(add);

        await service.queueCopies([job('a'), job('b')]);

        expect(add).toHaveBeenCalledTimes(2);
        expect(add).toHaveBeenCalledWith(
            'copy',
            job('a'),
            expect.objectContaining({
                jobId: 'file-copy-a-copy',
                attempts: 3,
            }),
        );
        expect(update).not.toHaveBeenCalled();
    });

    test('should mark only the copies that were not queued as ERROR', async () => {
        const { service, update } = setup((_name, data) =>
            data.sourceUuid === 'b'
                ? Promise.reject(new Error('redis is gone'))
                : Promise.resolve(),
        );

        await service.queueCopies([job('a'), job('b')]);

        expect(update).toHaveBeenCalledTimes(1);
        expect(update).toHaveBeenCalledWith(
            FileVersionEntity,
            {
                uuid: In(['b-copy']),
                state: FileState.UPLOADING,
                deletedAt: IsNull(),
            },
            expect.objectContaining({
                state: FileState.ERROR,
                copySourceVersionUuid: null,
            }),
        );
    });

    test('should give up on a queue that does not answer', async () => {
        jest.useFakeTimers();
        try {
            const { service, update } = setup(
                () => new Promise<void>(jest.fn()),
            );

            const queued = service.queueCopies([job('a')]);
            await jest.advanceTimersByTimeAsync(10_000);
            await queued;

            expect(update).toHaveBeenCalledTimes(1);
        } finally {
            jest.useRealTimers();
        }
    });

    test('should not fail the request if marking the copies fails', async () => {
        const { service, update } = setup(() =>
            Promise.reject(new Error('redis is gone')),
        );
        update.mockRejectedValue(new Error('database is gone'));

        await expect(service.queueCopies([job('a')])).resolves.toBeUndefined();
    });
});
