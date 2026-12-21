import { FileEventEntity } from '@kleinkram/backend-common/entities/file/file-event.entity';
import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import { IngestionJobEntity } from '@kleinkram/backend-common/entities/file/ingestion-job.entity';
import { IStorageBucket } from '@kleinkram/backend-common/modules/storage/types';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Repository } from 'typeorm';
import { RosBagHandler } from '../src/file-processor/handlers/bag.handler';
import { FileProcessingContext } from '../src/file-processor/handlers/file-handler.interface';
import { McapMetadataService } from '../src/file-processor/handlers/mcap-metadata.service';
import { RosBagMetadataService } from '../src/file-processor/handlers/rosbag-metadata.service';

// The queue consumer logger ships to Loki, keep it out of unit tests.
jest.mock('../src/logger', () => ({
    /* eslint-disable-next-line @typescript-eslint/naming-convention */
    __esModule: true,
    default: { warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

// NestJS ships as ES modules, which this jest setup cannot load. The handler
// only uses it for dependency injection decorators.
jest.mock('@nestjs/common', () => ({
    Injectable: () => jest.fn(),
    Inject: () => jest.fn(),
}));
jest.mock('@nestjs/typeorm', () => ({ InjectRepository: () => jest.fn() }));
jest.mock('../src/file-processor/handlers/mcap-metadata.service', () => ({}));
jest.mock('../src/file-processor/handlers/rosbag-metadata.service', () => ({}));
const mockConvert = jest.fn();
jest.mock('../src/file-processor/handlers/rosbag-converter', () => ({
    RosBagConverter: {
        convert: (...args: unknown[]): unknown => mockConvert(...args),
    },
}));
const mockInsertFile = jest.fn();
const mockSaveVersionContent = jest.fn();
jest.mock(
    '@kleinkram/backend-common/entities/file/file-version.helpers',
    () => {
        class MissionDeletedError extends Error {}
        return {
            buildFile: (values: unknown): unknown => values,
            insertFile: (...args: unknown[]): unknown =>
                mockInsertFile(...args),
            saveVersionContent: (...args: unknown[]): unknown =>
                mockSaveVersionContent(...args),
            MissionDeletedError,
        };
    },
);

const convert = mockConvert;

describe('ROS bag auto conversion', () => {
    let extractFromBag: jest.Mock;
    let handler: RosBagHandler;

    const process = (mission: unknown): Promise<void> =>
        handler.process({
            primaryFile: { filename: 'run.bag' } as FileEntity,
            filePath: '/work/run.bag',
            workDirectory: '/work',
            queueItem: { mission } as IngestionJobEntity,
        } as FileProcessingContext);

    beforeEach(() => {
        convert.mockReset();
        mockInsertFile.mockReset();
        mockSaveVersionContent.mockReset();
        convert.mockRejectedValue(new Error('conversion stopped by the test'));
        extractFromBag = jest.fn().mockResolvedValue(undefined);
        handler = new RosBagHandler(
            {
                manager: {},
                findOne: jest.fn().mockResolvedValue(null),
            } as unknown as Repository<FileEntity>,
            {
                save: jest.fn(),
            } as unknown as Repository<IngestionJobEntity>,
            {} as Repository<FileEventEntity>,
            {} as IStorageBucket,
            {} as McapMetadataService,
            {
                extractFromLocalFile: extractFromBag,
            } as unknown as RosBagMetadataService,
        );
    });

    it('should convert the bag if its project turns auto conversion on', async () => {
        await expect(
            process({ project: { autoConvert: true } }),
        ).rejects.toThrow('conversion stopped by the test');
        expect(convert).toHaveBeenCalledWith('/work/run.bag', '/work/run.mcap');
        expect(extractFromBag).not.toHaveBeenCalled();
    });

    it.each([
        ['auto conversion is off', { project: { autoConvert: false } }],
        ['the project is not loaded', { project: undefined }],
        ['the mission is not loaded', undefined],
    ])(
        'should only extract the topics from the bag if %s',
        async (_case, mission) => {
            await process(mission);
            expect(convert).not.toHaveBeenCalled();
            expect(extractFromBag).toHaveBeenCalledWith('/work/run.bag', {
                filename: 'run.bag',
            });
        },
    );

    it('if the mission was deleted during the conversion, should leave the bag as it is', async () => {
        const { MissionDeletedError } = jest.requireMock<{
            MissionDeletedError: new (message: string) => Error;
        }>('@kleinkram/backend-common/entities/file/file-version.helpers');
        const workDirectory = await mkdtemp(path.join(tmpdir(), 'bag-'));
        convert.mockImplementation((_bag: string, mcap: string) =>
            writeFile(mcap, ''),
        );
        mockInsertFile.mockRejectedValue(
            new MissionDeletedError('The mission was deleted'),
        );

        try {
            await expect(
                handler.process({
                    primaryFile: { filename: 'run.bag' } as FileEntity,
                    filePath: path.join(workDirectory, 'run.bag'),
                    workDirectory,
                    queueItem: {
                        mission: { project: { autoConvert: true } },
                    } as IngestionJobEntity,
                } as FileProcessingContext),
            ).rejects.toBeInstanceOf(MissionDeletedError);
        } finally {
            await rm(workDirectory, { recursive: true, force: true });
        }
        expect(mockSaveVersionContent).not.toHaveBeenCalled();
    });
});
