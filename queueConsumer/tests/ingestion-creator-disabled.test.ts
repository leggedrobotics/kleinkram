import { FileLocation, QueueState } from '@kleinkram/shared';
import { Job } from 'bull';
import { FileQueueProcessorProvider } from '../src/file-processor/file-queue-processor.provider';

// NestJS ships as ES modules, which this jest setup cannot load. The provider
// only uses it for dependency injection and queue decorators.
jest.mock('@nestjs/common', () => ({
    Inject: () => jest.fn(),
    Injectable: () => jest.fn(),
}));
jest.mock('@nestjs/typeorm', () => ({ InjectRepository: () => jest.fn() }));
jest.mock('@nestjs/bull', () => ({
    InjectQueue: () => jest.fn(),
    Process: () => jest.fn(),
    Processor: () => jest.fn(),
}));
jest.mock('../src/tracing', () => ({ TraceJob: () => jest.fn() }));
jest.mock(
    '@kleinkram/backend-common/entities/file/file-version.helpers',
    () => ({ saveVersionContent: jest.fn() }),
);
jest.mock('@kleinkram/backend-common/entities/file/file.entity', () => ({
    FileEntity: 'FileEntity',
}));
jest.mock(
    '@kleinkram/backend-common/entities/file/ingestion-job.entity',
    () => ({ IngestionJobEntity: 'IngestionJobEntity' }),
);
jest.mock(
    '@kleinkram/backend-common/services/attachment-index-backfill',
    () => ({ ATTACHMENT_INDEX_BACKFILL_JOB: 'attachment-index-backfill' }),
);
jest.mock(
    '@kleinkram/backend-common/services/recording-times-backfill',
    () => ({ RECORDING_TIMES_BACKFILL_JOB: 'recording-times-backfill' }),
);
jest.mock('@kleinkram/backend-common/services/topic-stats-backfill', () => ({
    TOPIC_STATS_BACKFILL_JOB: 'topic-stats-backfill',
}));
jest.mock(
    '../src/file-processor/attachment-index-backfill.service',
    () => ({}),
);
jest.mock('../src/file-processor/file-ingestion.service', () => ({}));
jest.mock('../src/file-processor/recording-times-backfill.service', () => ({}));
jest.mock('../src/file-processor/strategies/google-drive.strategy', () => ({}));
jest.mock('../src/file-processor/strategies/s3.strategy', () => ({}));
jest.mock('../src/file-processor/topic-stats-backfill.service', () => ({}));

const DISABLED_CREATOR = { uuid: 'creator-uuid', disabledAt: new Date() };

const setup = (location: FileLocation) => {
    const queueItem: Record<string, unknown> = {
        uuid: 'job-uuid',
        identifier: 'object-or-drive-id',
        location,
        state: QueueState.AWAITING_PROCESSING,
        creator: DISABLED_CREATOR,
    };
    const save = jest.fn();
    const processJob = jest.fn();
    const getMetadata = jest.fn().mockResolvedValue({ mimeType: 'text/plain' });
    const provider = new FileQueueProcessorProvider(
        {
            findOneOrFail: jest.fn().mockResolvedValue(queueItem),
            save,
        } as never,
        {} as never,
        {} as never,
        { processJob } as never,
        { getMetadata } as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
    );
    const job = { data: { queueUuid: 'job-uuid' } } as Job<{
        queueUuid: string;
    }>;
    return { provider, job, queueItem, save, processJob };
};

describe('Ingestion of a disabled creator', () => {
    it('if the creator of a Drive import is disabled, should cancel the job without fetching anything', async () => {
        const { provider, job, queueItem, save, processJob } = setup(
            FileLocation.DRIVE,
        );

        await provider.processDriveFile(job);

        expect(queueItem.state).toBe(QueueState.CANCELED);
        expect(save).toHaveBeenCalledWith(queueItem);
        expect(processJob).not.toHaveBeenCalled();
    });

    it('if the creator of a finished upload is disabled, should still process it', async () => {
        const { provider, job, queueItem, processJob } = setup(FileLocation.S3);

        await provider.processS3File(job);

        expect(processJob).toHaveBeenCalledWith(queueItem, expect.anything());
        expect(queueItem.state).toBe(QueueState.AWAITING_PROCESSING);
    });
});
