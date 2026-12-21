import { FileAuditService } from '@kleinkram/backend-common/audit/file-audit.service';
import { FileEventEntity } from '@kleinkram/backend-common/entities/file/file-event.entity';
import { FileVersionEntity } from '@kleinkram/backend-common/entities/file/file-version.entity';
import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import { IStorageBucket } from '@kleinkram/backend-common/modules/storage/types';
import type {
    FileCopyJobs,
    TriggerJobs,
    TypedJob,
    TypedQueue,
} from '@kleinkram/backend-common/queues/contracts';
import {
    fileCopyJobId,
    fileCopyTriggerJobId,
} from '@kleinkram/backend-common/queues/job-ids';
import { FileCopyJob } from '@kleinkram/backend-common/services/file-copy';
import { FileState, TriggerEvent } from '@kleinkram/shared';
import { FindOperator, Repository } from 'typeorm';
import { FileCopyProcessor } from '../src/file-copy/file-copy.processor';
import { FileCopyService } from '../src/file-copy/file-copy.service';
import {
    MAX_COPY_REQUEUES,
    requeueLostCopies,
} from '../src/file-copy/lost-copies';
import { failStaleUploads } from '../src/fileCleanup/failed-uploads';

// The queue consumer logger ships to Loki, keep it out of unit tests.
jest.mock('../src/logger', () => ({
    /* eslint-disable-next-line @typescript-eslint/naming-convention */
    __esModule: true,
    default: { warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

// NestJS ships as ES modules, which this jest setup cannot load. The services
// under test only use it for dependency injection decorators.
jest.mock('@nestjs/common', () => ({
    Injectable: () => jest.fn(),
    Inject: () => jest.fn(),
}));
jest.mock('@nestjs/typeorm', () => ({ InjectRepository: () => jest.fn() }));
jest.mock('@nestjs/bullmq', () => ({
    InjectQueue: () => jest.fn(),
    Processor: () => jest.fn(),
    OnWorkerEvent: () => jest.fn(),
    WorkerHost: Object,
}));
jest.mock('@kleinkram/backend-common/audit/file-audit.service', () => ({}));

const COPY = 'copy-uuid';
const SOURCE = 'source-uuid';
const SOURCE_VERSION = 'source-version-uuid';
const JOB: FileCopyJob = {
    copyUuid: COPY,
    sourceUuid: SOURCE,
    sourceVersionUuid: SOURCE_VERSION,
    sourceMissionUuid: 'source-mission',
    actorUuid: 'actor',
};

/** A file and its only version, which has the same uuid. */
interface Row {
    uuid: string;
    state: FileState;
    stateComment?: string | null;
    deletedAt?: Date | null;
    updatedAt?: Date;
    createdAt?: Date;
    copySourceVersionUuid?: string | null;
    copyRequeues?: number;
    fileUuid?: string;
    file?: { creator: { uuid: string } } | null;
}

const matches = (row: Row, where: Record<string, unknown>): boolean =>
    Object.entries(where).every(([key, condition]) => {
        const value = row[key as keyof Row];
        if (!(condition instanceof FindOperator)) return value === condition;
        if (condition.type === 'not') {
            return !matches(row, { [key]: condition.child });
        }
        if (condition.type === 'isNull') return !value;
        if (condition.type === 'lessThanOrEqual') {
            return (
                (value as Date).getTime() <=
                (condition.value as unknown as Date).getTime()
            );
        }
        throw new Error(`unsupported operator ${condition.type}`);
    });

/** Reads skip soft-deleted rows, `update` does not: as TypeORM does. */
const fakeRepository = (
    rows: Row[],
    events: unknown[],
): Repository<FileEntity> => {
    const read = ({
        activeVersion,
        ...where
    }: Record<string, unknown> & { activeVersion?: object }): (Row & {
        storageUuid: string;
    })[] =>
        rows
            .filter(
                (row) =>
                    !row.deletedAt &&
                    matches(row, { ...where, ...activeVersion }),
            )
            .map((row) => ({ ...row, storageUuid: row.uuid }));
    const update = (
        entity: unknown,
        where: Record<string, unknown>,
        changes: Partial<Row>,
    ): Promise<{ affected: number }> => {
        if (entity !== FileVersionEntity) throw new Error('unexpected');
        const affected = rows.filter((row) => matches(row, where));
        for (const row of affected) {
            for (const [key, value] of Object.entries(changes)) {
                // `KEEP_UPDATED_AT`
                if (typeof value === 'function') continue;
                Object.assign(row, { [key]: value });
            }
        }
        return Promise.resolve({ affected: affected.length });
    };
    return {
        find: ({ where }: { where: Record<string, unknown> }) =>
            Promise.resolve(read(where)),
        findOne: ({ where }: { where: Record<string, unknown> }) =>
            Promise.resolve(read(where)[0] ?? null),
        manager: {
            update,
            find: (
                _entity: unknown,
                { where }: { where: Record<string, unknown> },
            ) => Promise.resolve(read(where)),
            findOne: () => Promise.resolve({ fileUuid: SOURCE }),
            exists: (entity: unknown) => {
                if (entity !== FileEventEntity) throw new Error('unexpected');
                return Promise.resolve(events.length > 0);
            },
            /** Rolls the rows and events back if the callback throws. */
            transaction: async (
                callback: (manager: unknown) => Promise<unknown>,
            ) => {
                const before = rows.map((row) => ({ ...row }));
                const eventsBefore = events.length;
                try {
                    return await callback({
                        update,
                        // what `lockFile` selects
                        query: (_sql: string, [uuid]: [string]) =>
                            Promise.resolve(
                                read({ uuid }).map(() => ({
                                    activeVersionUuid: uuid,
                                })),
                            ),
                    });
                } catch (error: unknown) {
                    for (const [index, row] of rows.entries()) {
                        Object.assign(row, before[index]);
                    }
                    events.length = eventsBefore;
                    throw error;
                }
            },
        },
    } as unknown as Repository<FileEntity>;
};

/** A world with an accepted copy whose data is not copied yet. */
const setup = (overrides: Partial<Row> = {}) => {
    const copy: Row = {
        uuid: COPY,
        state: FileState.UPLOADING,
        copySourceVersionUuid: SOURCE_VERSION,
        ...overrides,
    };
    const rows = [copy];
    const objects = new Set([SOURCE_VERSION]);
    const events: unknown[] = [];
    /** A job whose id is taken is not added. */
    const triggers = new Map<string, unknown>();

    const storage = {
        getFileInfo: jest.fn((uuid: string) =>
            Promise.resolve(objects.has(uuid) ? { size: 1 } : undefined),
        ),
        copyFile: jest.fn((_source: string, target: string) => {
            objects.add(target);
            return Promise.resolve();
        }),
        deleteFile: jest.fn((uuid: string) => {
            objects.delete(uuid);
            return Promise.resolve();
        }),
        addTags: jest.fn(() => Promise.resolve()),
    };
    const audit = {
        logInTransaction: jest.fn(
            (_manager: unknown, type: string, context: unknown) => {
                events.push({ type, context });
                return Promise.resolve();
            },
        ),
    };
    const triggerQueue = {
        add: jest.fn(
            (_name: string, data: unknown, options: { jobId: string }) => {
                if (!triggers.has(options.jobId)) {
                    triggers.set(options.jobId, data);
                }
                return Promise.resolve();
            },
        ),
    };
    const service = new FileCopyService(
        fakeRepository(rows, events),
        storage as unknown as IStorageBucket,
        audit as unknown as FileAuditService,
        triggerQueue as unknown as TypedQueue<TriggerJobs>,
    );
    return {
        service,
        copy,
        objects,
        events,
        triggers,
        storage,
        audit,
        triggerQueue,
    };
};

describe('File Copy Service', () => {
    test('should copy the data, log one event and add one trigger', async () => {
        const world = setup();

        await world.service.copy(JOB, false);

        expect(world.copy.state).toBe(FileState.OK);
        expect(world.copy.copySourceVersionUuid).toBeNull();
        expect(world.objects).toContain(COPY);
        expect(world.events).toHaveLength(1);
        expect([...world.triggers]).toEqual([
            [
                fileCopyTriggerJobId(COPY),
                { fileUuid: COPY, event: TriggerEvent.UPLOAD },
            ],
        ]);
    });

    test('should have no effect if a finished job runs again', async () => {
        const world = setup();
        await world.service.copy(JOB, false);
        world.storage.copyFile.mockClear();

        await world.service.copy(JOB, false);

        expect(world.copy.state).toBe(FileState.OK);
        expect(world.objects).toContain(COPY);
        expect(world.storage.copyFile).not.toHaveBeenCalled();
        expect(world.events).toHaveLength(1);
        expect(world.triggers.size).toBe(1);
    });

    test('should finish once if two workers run the same job', async () => {
        const world = setup();

        await Promise.all([
            world.service.copy(JOB, false),
            world.service.copy(JOB, false),
        ]);

        expect(world.copy.state).toBe(FileState.OK);
        expect(world.objects).toContain(COPY);
        expect(world.events).toHaveLength(1);
        expect(world.triggers.size).toBe(1);
    });

    test('should add the trigger in the next run if the worker died before it', async () => {
        const world = setup();
        world.triggerQueue.add.mockRejectedValueOnce(
            new Error('redis is gone'),
        );
        await expect(world.service.copy(JOB, false)).rejects.toThrow();
        expect(world.triggers.size).toBe(0);

        await world.service.copy(JOB, false);

        expect(world.events).toHaveLength(1);
        expect(world.triggers.size).toBe(1);
    });

    test('should keep a finished copy OK if its trigger cannot be added', async () => {
        const world = setup();
        world.triggerQueue.add.mockRejectedValue(new Error('redis is gone'));

        await expect(world.service.copy(JOB, true)).rejects.toThrow();

        expect(world.copy.state).toBe(FileState.OK);
        expect(world.objects).toContain(COPY);
    });

    test('should stay UPLOADING and retry if the audit event cannot be written', async () => {
        const world = setup();
        world.audit.logInTransaction.mockRejectedValueOnce(new Error('db'));

        await expect(world.service.copy(JOB, false)).rejects.toThrow('db');
        expect(world.copy.state).toBe(FileState.UPLOADING);

        await world.service.copy(JOB, false);
        expect(world.copy.state).toBe(FileState.OK);
        expect(world.events).toHaveLength(1);
    });

    test('should keep a copy OK if its tags cannot be written', async () => {
        const world = setup();
        world.storage.addTags.mockRejectedValue(new Error('timeout'));

        await world.service.copy(JOB, true);

        expect(world.copy.state).toBe(FileState.OK);
    });

    test('should fail without a retry if the source object is missing', async () => {
        const world = setup();
        world.objects.delete(SOURCE_VERSION);

        await world.service.copy(JOB, false);

        expect(world.copy.state).toBe(FileState.ERROR);
        expect(world.copy.stateComment).toContain('original');
        expect(world.events).toHaveLength(0);
        expect(world.triggers.size).toBe(0);
    });

    test('should mark the copy as ERROR only after the last attempt', async () => {
        const world = setup();
        world.storage.copyFile.mockRejectedValue(new Error('slow down'));

        await expect(world.service.copy(JOB, false)).rejects.toThrow();
        expect(world.copy.state).toBe(FileState.UPLOADING);
        expect(world.copy.copySourceVersionUuid).toBe(SOURCE_VERSION);

        await expect(world.service.copy(JOB, true)).rejects.toThrow();
        expect(world.copy.state).toBe(FileState.ERROR);
        expect(world.copy.copySourceVersionUuid).toBeNull();
        expect(world.copy.stateComment).toBe(
            'Copying the data failed: slow down',
        );
    });

    test('should not finish a copy that is deleted while it is made', async () => {
        const world = setup();
        world.storage.copyFile.mockImplementation((_source, target) => {
            world.objects.add(target);
            world.copy.deletedAt = new Date();
            return Promise.resolve();
        });

        await world.service.copy(JOB, false);

        expect(world.copy.state).toBe(FileState.UPLOADING);
        expect(world.events).toHaveLength(0);
        expect(world.triggers.size).toBe(0);
        // removed by the retention, like every object of a deleted file
        expect(world.storage.deleteFile).not.toHaveBeenCalled();
    });

    test('should keep the object of a deleted copy if its job runs again', async () => {
        const world = setup({ state: FileState.OK, deletedAt: new Date() });
        world.objects.add(COPY);

        await world.service.copy(JOB, false);

        expect(world.objects).toContain(COPY);
        expect(world.storage.copyFile).not.toHaveBeenCalled();
        expect(world.triggers.size).toBe(0);
    });

    test('should keep the object if the copy was changed but not deleted', async () => {
        const world = setup();
        world.storage.copyFile.mockImplementation((_source, target) => {
            world.objects.add(target);
            world.copy.state = FileState.ERROR;
            return Promise.resolve();
        });

        await world.service.copy(JOB, false);

        expect(world.copy.state).toBe(FileState.ERROR);
        expect(world.objects).toContain(COPY);
        expect(world.events).toHaveLength(0);
    });

    test('should not copy a file that could not be queued', async () => {
        const world = setup({ state: FileState.ERROR });

        await world.service.copy(JOB, false);

        expect(world.storage.copyFile).not.toHaveBeenCalled();
        expect(world.triggers.size).toBe(0);
    });
});

const job = (attemptsMade: number): TypedJob<FileCopyJobs> =>
    ({
        id: String(attemptsMade),
        name: 'copy',
        queueName: 'file-copies',
        data: JOB,
        attemptsMade,
        opts: { attempts: 3 },
    }) as unknown as TypedJob<FileCopyJobs>;

/** A queued job in the given BullMQ state. */
const jobIn = (state: string): { getState: () => Promise<string> } => ({
    getState: () => Promise.resolve(state),
});

describe('File Copy Processor', () => {
    test('should tell the service which attempt is the last one', async () => {
        const service = { copy: jest.fn(() => Promise.resolve()) };
        const processor = new FileCopyProcessor(
            service as unknown as FileCopyService,
        );

        await processor.process(job(1));
        await processor.process(job(2));

        expect(service.copy).toHaveBeenNthCalledWith(1, JOB, false);
        expect(service.copy).toHaveBeenNthCalledWith(2, JOB, true);
    });

    test('should mark a copy as ERROR if its worker died too often', async () => {
        const world = setup();
        const processor = new FileCopyProcessor(world.service);

        await processor.onFailed(job(0), new Error('some attempt failed'));
        expect(world.copy.state).toBe(FileState.UPLOADING);

        await processor.onFailed(
            job(0),
            new Error('job stalled more than allowable limit'),
        );
        expect(world.copy.state).toBe(FileState.ERROR);
    });
});

describe('Cleanup of Failed Uploads', () => {
    const HOUR = 60 * 60 * 1000;
    const stale = (uuid: string): Row => ({
        uuid,
        state: FileState.UPLOADING,
        updatedAt: new Date(Date.now() - 13 * HOUR),
    });
    const log = { debug: jest.fn() };

    test('should fail stale uploads but no pending copies', async () => {
        const rows = [
            stale('upload'),
            stale('queued'),
            stale('running'),
            stale('retrying'),
            stale('dead'),
            { ...stale('recent'), updatedAt: new Date() },
        ];
        const jobs: Record<string, ReturnType<typeof jobIn>> = {
            queued: jobIn('waiting'),
            running: jobIn('active'),
            retrying: jobIn('delayed'),
            dead: jobIn('failed'),
        };

        const failed = await failStaleUploads(
            fakeRepository(rows, []),
            (uuid) => Promise.resolve(jobs[uuid]),
            log,
        );

        expect(failed.map((file) => file.uuid)).toEqual(['upload', 'dead']);
        expect(
            rows
                .filter((row) => row.state === FileState.ERROR)
                .map((row) => row.uuid),
        ).toEqual(['upload', 'dead']);
    });

    test('should leave copies with a source to the sweep of lost copies', async () => {
        const copy = {
            ...stale('copy'),
            copySourceVersionUuid: SOURCE_VERSION,
        };

        const failed = await failStaleUploads(
            fakeRepository([copy], []),
            () => Promise.resolve(undefined),
            log,
        );

        expect(failed).toEqual([]);
        expect(copy.state).toBe(FileState.UPLOADING);
    });

    test('should not touch a copy that finishes meanwhile', async () => {
        const copy = stale('copy');

        const failed = await failStaleUploads(
            fakeRepository([copy], []),
            () => {
                copy.state = FileState.OK;
                return Promise.resolve(undefined);
            },
            log,
        );

        expect(failed).toEqual([]);
        expect(copy.state).toBe(FileState.OK);
    });
});

/** Keeps ended jobs and ignores a job whose id is taken: as BullMQ does. */
const fakeQueue = (states: Record<string, string> = {}) => {
    const jobs = new Map(
        Object.entries(states).map(([uuid, state]) => [
            fileCopyJobId(uuid),
            state,
        ]),
    );
    const added: FileCopyJob[] = [];
    const queue = {
        getJob: (id: string) => {
            const state = jobs.get(id);
            return Promise.resolve(
                state === undefined
                    ? undefined
                    : {
                          getState: () => Promise.resolve(state),
                          remove: () => {
                              jobs.delete(id);
                              return Promise.resolve();
                          },
                      },
            );
        },
        add: jest.fn(
            (_name: string, data: FileCopyJob, options: { jobId: string }) => {
                if (jobs.has(options.jobId)) return Promise.resolve();
                jobs.set(options.jobId, 'waiting');
                added.push(data);
                return Promise.resolve();
            },
        ),
    };
    return {
        queue: queue as unknown as TypedQueue<FileCopyJobs>,
        add: queue.add,
        jobs,
        added,
    };
};

describe('Sweep of Lost Copies', () => {
    const lostCopy = (overrides: Partial<Row> = {}): Row => ({
        uuid: COPY,
        state: FileState.UPLOADING,
        copySourceVersionUuid: SOURCE_VERSION,
        fileUuid: COPY,
        copyRequeues: 0,
        file: { creator: { uuid: 'actor' } },
        createdAt: new Date(Date.now() - 60 * 60 * 1000),
        ...overrides,
    });

    const log = { error: jest.fn() };
    const sweep = (rows: Row[], queue: TypedQueue<FileCopyJobs>) =>
        requeueLostCopies(fakeRepository(rows, []).manager, queue, log);

    test('should queue a copy without a job again, once', async () => {
        const copy = lostCopy();
        const { queue, added } = fakeQueue();

        expect(await sweep([copy], queue)).toEqual({ requeued: 1, failed: 0 });
        expect(await sweep([copy], queue)).toEqual({ requeued: 0, failed: 0 });

        expect(added).toEqual([
            {
                copyUuid: COPY,
                sourceUuid: SOURCE,
                sourceVersionUuid: SOURCE_VERSION,
                actorUuid: 'actor',
            },
        ]);
        expect(copy.state).toBe(FileState.UPLOADING);
        expect(copy.copySourceVersionUuid).toBe(SOURCE_VERSION);
    });

    test.each([
        'waiting',
        'active',
        'delayed',
        'prioritized',
        'waiting-children',
    ])('should leave a copy with a job that is %s alone', async (state) => {
        const copy = lostCopy();
        const { queue, added, jobs } = fakeQueue({ [COPY]: state });

        await sweep([copy], queue);

        expect(added).toEqual([]);
        expect(copy.copyRequeues).toBe(0);
        expect(jobs.get(fileCopyJobId(COPY))).toBe(state);
    });

    test('should replace a kept job that failed', async () => {
        const copy = lostCopy();
        const { queue, added } = fakeQueue({ [COPY]: 'failed' });

        await sweep([copy], queue);

        expect(added).toHaveLength(1);
    });

    test.each([
        ['just accepted', { createdAt: new Date() }],
        ['finished', { state: FileState.OK }],
        ['deleted', { file: null }],
        ['an upload', { copySourceVersionUuid: null }],
    ])(
        'should leave a file that is %s alone',
        async (_what, overrides: Partial<Row>) => {
            const { queue, added } = fakeQueue();

            await sweep([lostCopy(overrides)], queue);

            expect(added).toEqual([]);
        },
    );

    test('should mark a copy that is lost too often as ERROR', async () => {
        const copy = lostCopy();
        const { queue, jobs, added } = fakeQueue();
        for (let round = 0; round < MAX_COPY_REQUEUES; round++) {
            await sweep([copy], queue);
            jobs.clear();
        }
        expect(added).toHaveLength(MAX_COPY_REQUEUES);
        expect(copy.state).toBe(FileState.UPLOADING);

        expect(await sweep([copy], queue)).toEqual({ requeued: 0, failed: 1 });

        expect(added).toHaveLength(MAX_COPY_REQUEUES);
        expect(copy.state).toBe(FileState.ERROR);
        expect(copy.stateComment).toContain('interrupted');
        expect(copy.copySourceVersionUuid).toBeNull();
    });

    test('should continue with the other copies if one fails', async () => {
        const { queue, add, added } = fakeQueue();
        add.mockRejectedValueOnce(new Error('redis is gone'));

        await sweep([lostCopy(), lostCopy({ uuid: 'other-copy' })], queue);

        expect(added.map((job) => job.copyUuid)).toEqual(['other-copy']);
        expect(log.error).toHaveBeenCalled();
    });
});
