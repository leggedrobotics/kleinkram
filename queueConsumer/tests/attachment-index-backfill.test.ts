import { FileVersionEntity } from '@kleinkram/backend-common/entities/file/file-version.entity';
import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import { IStorageBucket } from '@kleinkram/backend-common/modules/storage/types';
import { ATTACHMENT_INDEX_VERSION } from '@kleinkram/backend-common/services/attachment-index-backfill';
import { FileType } from '@kleinkram/shared';
import { FindOperator, Repository } from 'typeorm';
import { AttachmentIndexBackfillService } from '../src/file-processor/attachment-index-backfill.service';
import { AttachmentIndex } from '../src/file-processor/handlers/mcap-attachments';
import { McapMetadataService } from '../src/file-processor/handlers/mcap-metadata.service';

// The queue consumer logger ships to Loki, keep it out of unit tests.
jest.mock('../src/logger', () => ({
    /* eslint-disable-next-line @typescript-eslint/naming-convention */
    __esModule: true,
    default: { warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

// NestJS ships as ES modules, which this jest setup cannot load. The service
// under test only uses it for dependency injection decorators, and is built
// by hand below.
jest.mock('@nestjs/common', () => ({
    Injectable: () => jest.fn(),
    Inject: () => jest.fn(),
}));
jest.mock('@nestjs/typeorm', () => ({
    InjectRepository: () => jest.fn(),
}));

interface FakeVersion {
    uuid: string;
    type: FileType;
    attachmentIndexVersion: number;
    attachmentIndexFailures: number;
    unindexedAttachmentCount: number | null;
}

interface Criteria {
    uuid: string;
    attachmentIndexVersion?: FindOperator<number>;
}

/**
 * One MCAP file and its version, with an entity manager that applies the
 * updates and attachment writes the backfill makes.
 */
function fakeDatabase() {
    const version: FakeVersion = {
        uuid: 'version-uuid',
        type: FileType.MCAP,
        attachmentIndexVersion: 0,
        attachmentIndexFailures: 0,
        unindexedAttachmentCount: null,
    };
    const attachments: unknown[] = [];

    const matches = (criteria: Criteria): boolean => {
        const guard = criteria.attachmentIndexVersion;
        return (
            criteria.uuid === version.uuid &&
            (guard === undefined ||
                version.attachmentIndexVersion < guard.value)
        );
    };

    const manager = {
        update: (
            entity: unknown,
            criteria: Criteria,
            values: Record<string, unknown>,
        ) => {
            expect(entity).toBe(FileVersionEntity);
            const { updatedAt, attachmentIndexFailures, ...columns } = values;
            // The backfill must never bump `updatedAt`.
            expect(typeof updatedAt).toBe('function');
            if (!matches(criteria)) return Promise.resolve({ affected: 0 });
            Object.assign(version, columns);
            if (attachmentIndexFailures !== undefined) {
                // the backfill increments in SQL, so concurrent runs add up
                expect(typeof attachmentIndexFailures).toBe('function');
                version.attachmentIndexFailures += 1;
            }
            return Promise.resolve({ affected: 1 });
        },
        delete: () => {
            attachments.length = 0;
            return Promise.resolve();
        },
        create: (_entity: unknown, row: unknown) => row,
        save: (_entity: unknown, rows: unknown[]) => {
            attachments.push(...rows);
            return Promise.resolve(rows);
        },
    };

    const fileRepo = {
        findOne: () =>
            Promise.resolve(
                version.type === FileType.MCAP &&
                    version.attachmentIndexVersion < ATTACHMENT_INDEX_VERSION
                    ? {
                          uuid: 'file-uuid',
                          filename: 'run.mcap',
                          storageUuid: version.uuid,
                          attachmentIndexFailures:
                              version.attachmentIndexFailures,
                      }
                    : null,
            ),
        manager: {
            ...manager,
            transaction: (run: (m: typeof manager) => Promise<void>) =>
                run(manager),
        },
    } as unknown as Repository<FileEntity>;

    return { fileRepo, version, attachments };
}

const INDEX: AttachmentIndex = {
    attachments: [
        {
            ordinal: 0,
            name: 'calibration/cam0.yaml',
            mediaType: 'application/yaml',
            logTime: 1n,
            createTime: null,
            recordOffset: 8n,
            recordLength: 100n,
            dataOffset: 60n,
            dataSize: 44n,
        },
    ],
    unindexedCount: null,
} as unknown as AttachmentIndex;

/** Storage whose presign fails as often as given, then succeeds. */
const storageFailing = (
    times: number,
): { storage: IStorageBucket; presign: jest.Mock } => {
    const presign = jest.fn(() => Promise.resolve('http://storage/run.mcap'));
    for (let index = 0; index < times; index++) {
        presign.mockImplementationOnce(() =>
            Promise.reject(new Error('connect ETIMEDOUT')),
        );
    }
    return {
        storage: {
            getInternalPresignedDownloadUrl: presign,
        } as unknown as IStorageBucket,
        presign,
    };
};

const mcapReading = (index: AttachmentIndex): McapMetadataService =>
    ({
        probeAttachmentIndexFromUrl: jest.fn(() => Promise.resolve(index)),
    }) as unknown as McapMetadataService;

describe('Attachment index backfill', () => {
    test('should store the index and the version when the summary can be read', async () => {
        const { fileRepo, version, attachments } = fakeDatabase();
        const service = new AttachmentIndexBackfillService(
            fileRepo,
            storageFailing(0).storage,
            mcapReading(INDEX),
        );

        expect(await service.backfillFile('file-uuid')).toBe('updated');

        expect(version.attachmentIndexVersion).toBe(ATTACHMENT_INDEX_VERSION);
        expect(version.attachmentIndexFailures).toBe(0);
        expect(attachments).toHaveLength(1);
    });

    test('if the storage read fails, should count the failure and keep the file unindexed until a later read succeeds', async () => {
        const { fileRepo, version, attachments } = fakeDatabase();
        const service = new AttachmentIndexBackfillService(
            fileRepo,
            storageFailing(1).storage,
            mcapReading(INDEX),
        );

        expect(await service.backfillFile('file-uuid')).toBe('failed');
        expect(version.attachmentIndexVersion).toBe(0);
        expect(version.attachmentIndexFailures).toBe(1);
        expect(attachments).toHaveLength(0);

        expect(await service.backfillFile('file-uuid')).toBe('updated');
        expect(version.attachmentIndexVersion).toBe(ATTACHMENT_INDEX_VERSION);
        expect(version.attachmentIndexFailures).toBe(1);
        expect(attachments).toHaveLength(1);
    });

    test('if the summary cannot be parsed, should count the failure without writing attachments', async () => {
        const { fileRepo, version, attachments } = fakeDatabase();
        const service = new AttachmentIndexBackfillService(
            fileRepo,
            storageFailing(0).storage,
            {
                probeAttachmentIndexFromUrl: jest.fn(() =>
                    Promise.reject(new Error('Invalid magic')),
                ),
            } as unknown as McapMetadataService,
        );

        expect(await service.backfillFile('file-uuid')).toBe('failed');
        expect(await service.backfillFile('file-uuid')).toBe('failed');

        expect(version.attachmentIndexVersion).toBe(0);
        expect(version.attachmentIndexFailures).toBe(2);
        expect(attachments).toHaveLength(0);
    });

    test('should skip a file that is already indexed', async () => {
        const { fileRepo, version } = fakeDatabase();
        version.attachmentIndexVersion = ATTACHMENT_INDEX_VERSION;
        const { storage, presign } = storageFailing(0);
        const service = new AttachmentIndexBackfillService(
            fileRepo,
            storage,
            mcapReading(INDEX),
        );

        expect(await service.backfillFile('file-uuid')).toBe('skipped');
        expect(presign).not.toHaveBeenCalled();
    });
});
