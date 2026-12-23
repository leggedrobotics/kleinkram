import { enqueue } from '@kleinkram/backend-common/queues/contracts';
import { FileLocation, QueueState } from '@kleinkram/shared';
import { FileQueueProcessorProvider } from '../src/file-processor/file-queue-processor.provider';
import {
    driveFileType,
    normalizeDriveFilename,
    unsupportedDriveFileMessage,
} from '../src/file-processor/helper/drive-file-type';

// NestJS ships as ESM, which ts-jest cannot load: the decorators become no-ops
// and the injected services stand-ins, since the tests pass their own.
jest.mock('@nestjs/common', () => ({
    Injectable: () => jest.fn(),
    Inject: () => jest.fn(),
}));
jest.mock('@nestjs/typeorm', () => ({ InjectRepository: () => jest.fn() }));
jest.mock('@nestjs/bullmq', () => ({
    InjectQueue: () => jest.fn(),
    Processor: () => jest.fn(),
}));
jest.mock('../src/worker-host', () => ({ LoggedWorkerHost: jest.fn() }));
jest.mock('../src/tracing', () => ({ TraceJob: () => jest.fn() }));
jest.mock('../src/file-processor/file-ingestion.service', () => ({
    FileIngestionService: jest.fn(),
}));
jest.mock('../src/file-processor/strategies/google-drive.strategy', () => ({
    GoogleDriveStrategy: jest.fn(),
}));
jest.mock('../src/file-processor/strategies/s3.strategy', () => ({
    S3Strategy: jest.fn(),
}));
jest.mock('../src/file-processor/recording-times-backfill.service', () => ({
    RecordingTimesBackfillService: jest.fn(),
}));
jest.mock('../src/file-processor/topic-stats-backfill.service', () => ({
    TopicStatsBackfillService: jest.fn(),
}));
jest.mock('../src/file-processor/attachment-index-backfill.service', () => ({
    AttachmentIndexBackfillService: jest.fn(),
}));
jest.mock('@kleinkram/backend-common/queues/contracts', () => ({
    enqueue: jest.fn(),
    FileJob: { PROCESS_DRIVE_FILE: 'PROCESS_DRIVE_FILE' },
    QueueName: { FILES: 'files' },
}));
jest.mock(
    '@kleinkram/backend-common/entities/file/file-version.helpers',
    () => ({ saveVersionContent: jest.fn() }),
);
jest.mock('../src/logger', () => ({
    /* eslint-disable-next-line @typescript-eslint/naming-convention */
    __esModule: true,
    default: { warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const enqueueMock = enqueue as jest.Mock;

const FOLDER = 'application/vnd.google-apps.folder';

interface SavedJob {
    uuid: string;
    identifier: string;
    displayName: string;
    state: QueueState;
    errorMessage?: string;
}

interface DriveImport {
    expandDriveFolder(job: unknown): Promise<void>;
    processDriveFile(job: { queueUuid: string }): Promise<void>;
}

const buildProcessor = (options: {
    drive: { listFiles?: jest.Mock; getMetadata?: jest.Mock };
    processJob?: jest.Mock;
    stored?: unknown;
}): { processor: DriveImport; saved: SavedJob[] } => {
    const saved: SavedJob[] = [];
    const queueRepo = {
        create: (job: Omit<SavedJob, 'uuid'>) => ({ ...job }),
        save: jest.fn((job: Partial<SavedJob>) => {
            const copy = {
                ...job,
                uuid: job.uuid ?? `job-${String(saved.length)}`,
            } as SavedJob;
            saved.push(copy);
            return Promise.resolve(copy);
        }),
        findOneOrFail: jest.fn().mockResolvedValue(options.stored),
    };
    const processor = new FileQueueProcessorProvider(
        queueRepo as never,
        {} as never,
        {} as never,
        { processJob: options.processJob ?? jest.fn() } as never,
        options.drive as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
    ) as unknown as DriveImport;
    return { processor, saved };
};

describe('Drive import file types', () => {
    beforeEach(() => {
        enqueueMock.mockReset();
    });

    it('should lowercase only the extension of a Drive file name', () => {
        expect(normalizeDriveFilename('Run_01.MCAP')).toBe('Run_01.mcap');
        expect(normalizeDriveFilename('Calib.YML')).toBe('Calib.yml');
        expect(normalizeDriveFilename('README')).toBe('README');
    });

    it('should take the type from the extension regardless of case', () => {
        expect(driveFileType('flight.BAG')).toBe('BAG');
        expect(driveFileType('notes.pdf')).toBe('PDF');
        expect(driveFileType('scan.pcd')).toBeUndefined();
        expect(driveFileType('Meeting notes')).toBeUndefined();
    });

    it('should name the extension in the reason a file is skipped', () => {
        expect(unsupportedDriveFileMessage('scan.PCD')).toBe(
            '.pcd files are not supported.',
        );
        expect(unsupportedDriveFileMessage('Meeting notes')).toBe(
            'Meeting notes has no file extension, so its type is unknown.',
        );
    });

    it('if a Drive folder queues supported files and subfolders but lists other files as unsupported', async () => {
        const listFiles = jest.fn().mockResolvedValue([
            {
                id: 'a',
                name: 'run.MCAP',
                mimeType: 'application/octet-stream',
            },
            {
                id: 'b',
                name: 'scan.pcd',
                mimeType: 'application/octet-stream',
            },
            {
                id: 'c',
                name: 'Field notes',
                mimeType: 'application/vnd.google-apps.document',
            },
            { id: 'd', name: 'day2', mimeType: FOLDER },
        ]);
        const { processor, saved } = buildProcessor({ drive: { listFiles } });

        await processor.expandDriveFolder({
            uuid: 'parent',
            identifier: 'folder',
            state: QueueState.PROCESSING,
        });

        const byId = new Map(saved.map((job) => [job.identifier, job]));
        expect(byId.get('a')).toMatchObject({
            displayName: 'run.mcap',
            state: QueueState.AWAITING_PROCESSING,
        });
        expect(byId.get('b')).toMatchObject({
            state: QueueState.UNSUPPORTED_FILE_TYPE,
            errorMessage: '.pcd files are not supported.',
        });
        expect(byId.get('c')).toMatchObject({
            state: QueueState.UNSUPPORTED_FILE_TYPE,
        });
        expect(byId.get('d')).toMatchObject({
            state: QueueState.AWAITING_PROCESSING,
        });
        expect(byId.get('folder')).toMatchObject({
            state: QueueState.COMPLETED,
        });

        const calls = enqueueMock.mock.calls as [
            unknown,
            unknown,
            { queueUuid: string },
        ][];
        const queued = calls.map(
            (call) =>
                saved.find((job) => job.uuid === call[2].queueUuid)?.identifier,
        );
        expect(queued).toHaveLength(2);
        expect(new Set(queued)).toEqual(new Set(['a', 'd']));
    });

    it('if a single Drive file of an unsupported type is never downloaded', async () => {
        const processJob = jest.fn();
        const { processor, saved } = buildProcessor({
            drive: {
                getMetadata: jest
                    .fn()
                    .mockResolvedValue({ name: 'report.docx', mimeType: 'x' }),
            },
            processJob,
            stored: {
                uuid: 'single',
                identifier: 'file',
                displayName: 'Google Drive File (file)',
                state: QueueState.AWAITING_PROCESSING,
                location: FileLocation.DRIVE,
            },
        });

        await processor.processDriveFile({ queueUuid: 'single' });

        expect(processJob).not.toHaveBeenCalled();
        expect(saved.at(-1)).toMatchObject({
            displayName: 'report.docx',
            state: QueueState.UNSUPPORTED_FILE_TYPE,
            errorMessage: '.docx files are not supported.',
        });
    });
});
