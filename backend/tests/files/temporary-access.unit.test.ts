jest.mock('@kleinkram/backend-common/environment', () => ({
    /* eslint-disable-next-line @typescript-eslint/naming-convention */
    __esModule: true,
    default: {
        S3_DATA_BUCKET_NAME: 'test-bucket',
    },
}));

import { TemporaryAccessRequestDto } from '@kleinkram/api-dto';
import {
    ActionTemplateEntity,
    CategoryEntity,
    FileEntity,
    FileVersionEntity,
    MissionEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import { FileAuditService } from '@kleinkram/backend-common/audit/file-audit.service';
import { ActionDispatcherService } from '@kleinkram/backend-common/modules/action-dispatcher/action-dispatcher.service';
import { IStorageBucket } from '@kleinkram/backend-common/modules/storage/types';
import { FileState, MAX_FILES_PER_UPLOAD_REQUEST } from '@kleinkram/shared';
import { ConflictException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { Counter } from 'prom-client';
import { DataSource, Repository } from 'typeorm';
import { MissionGuardService } from '../../src/endpoints/auth/mission-guard.service';
import { FileLifecycleService } from '../../src/services/file-lifecycle.service';
import { TriggerService } from '../../src/services/trigger.service';

const MISSION_UUID = '6f1c1a4e-3b8f-4f0e-9d2a-1c2b3d4e5f60';

const errorsFor = (plain: object): string[] =>
    validateSync(plainToInstance(TemporaryAccessRequestDto, plain)).map(
        (error) => error.property,
    );

describe('TemporaryAccessRequestDto', () => {
    it('accepts a normal request', () => {
        expect(
            errorsFor({
                filenames: ['first.bag'],
                missionUUID: MISSION_UUID,
                fileSizes: [0],
            }),
        ).toEqual([]);
    });

    it('rejects negative file sizes', () => {
        expect(
            errorsFor({
                filenames: ['first.bag', 'second.bag'],
                missionUUID: MISSION_UUID,
                fileSizes: [1_000_000, -1_000_000],
            }),
        ).toEqual(['fileSizes']);
    });

    it('rejects more filenames than the per-request limit', () => {
        const filenames = Array.from(
            { length: MAX_FILES_PER_UPLOAD_REQUEST + 1 },
            (_, index) => `file_${index.toString()}.bag`,
        );
        expect(errorsFor({ filenames, missionUUID: MISSION_UUID })).toEqual([
            'filenames',
        ]);
    });

    it('rejects more file sizes than the per-request limit', () => {
        expect(
            errorsFor({
                filenames: ['first.bag'],
                missionUUID: MISSION_UUID,
                fileSizes: Array.from(
                    { length: MAX_FILES_PER_UPLOAD_REQUEST + 1 },
                    () => 1,
                ),
            }),
        ).toEqual(['fileSizes']);
    });
});

describe('FileLifecycleService.getTemporaryAccess credential issuing', () => {
    let events: string[];
    let existingFiles: Partial<FileEntity>[];
    let generateTemporaryCredential: jest.Mock;
    let versionUpdate: jest.Mock;
    let service: FileLifecycleService;

    beforeEach(() => {
        events = [];
        existingFiles = [];
        generateTemporaryCredential = jest
            .fn()
            .mockImplementation((uuid: string) => {
                events.push(`sts:${uuid}`);
                return Promise.resolve({ accessKey: uuid });
            });
        versionUpdate = jest.fn().mockResolvedValue({ affected: 1 });
        const locking = {
            query: jest.fn().mockResolvedValue([{ activeVersionUuid: null }]),
            update: versionUpdate,
        };

        let rows = 0;
        const nestedManager = {
            // the mission a new file goes into exists
            query: jest.fn().mockResolvedValue([{}]),
            create: jest.fn((_entity: unknown, data: object) => data),
            save: jest.fn((_entity: unknown, data: object) =>
                // new rows get their uuid here, a new file brings its own
                Promise.resolve(
                    Object.assign(data, { uuid: `row-${String(++rows)}` }),
                ),
            ),
            transaction: (
                callback: (m: unknown) => Promise<unknown>,
            ): Promise<unknown> => callback(nestedManager),
        };
        const manager = {
            find: jest.fn(() => Promise.resolve(existingFiles)),
            transaction: jest.fn(
                (callback: (m: typeof nestedManager) => Promise<unknown>) =>
                    callback(nestedManager),
            ),
        };
        const dataSource = {
            transaction: jest.fn(
                async (callback: (m: typeof manager) => Promise<unknown>) => {
                    const result = await callback(manager);
                    events.push('commit');
                    return result;
                },
            ),
        } as unknown as DataSource;

        service = new FileLifecycleService(
            {
                manager: {
                    transaction: (
                        callback: (m: unknown) => Promise<unknown>,
                    ): Promise<unknown> => callback(locking),
                },
            } as unknown as Repository<FileEntity>,
            {
                findOneOrFail: jest
                    .fn()
                    .mockResolvedValue({ uuid: MISSION_UUID }),
            } as unknown as Repository<MissionEntity>,
            {
                findOneOrFail: jest.fn().mockResolvedValue({ uuid: 'user' }),
            } as unknown as Repository<UserEntity>,
            {} as unknown as Repository<CategoryEntity>,
            { generateTemporaryCredential } as unknown as IStorageBucket,
            dataSource,
            {
                log: jest.fn(),
                logInTransaction: jest.fn(),
            } as unknown as FileAuditService,
            {} as unknown as TriggerService,
            {} as unknown as MissionGuardService,
            {} as unknown as Repository<ActionTemplateEntity>,
            {} as unknown as ActionDispatcherService,
            { inc: jest.fn() } as unknown as Counter,
        );
    });

    it('issues credentials only after the transaction commits', async () => {
        const result = await service.getTemporaryAccess(
            ['first.bag', 'second.bag'],
            MISSION_UUID,
            'user',
        );

        const uuids = result.data.map((entry) => String(entry.fileUUID));
        expect(new Set(uuids).size).toBe(2);
        expect(events).toEqual([
            'commit',
            ...uuids.map((uuid) => `sts:${uuid}`),
        ]);
        expect(events).toEqual(['commit', 'sts:row-3', 'sts:row-6']);
    });

    it('issues no credentials when a later file conflicts', async () => {
        existingFiles = [{ filename: 'second.bag', state: FileState.OK }];

        await expect(
            service.getTemporaryAccess(
                ['first.bag', 'second.bag'],
                MISSION_UUID,
                'user',
            ),
        ).rejects.toBeInstanceOf(ConflictException);
        expect(generateTemporaryCredential).not.toHaveBeenCalled();
    });

    it('cancels the reserved files when issuing credentials fails', async () => {
        generateTemporaryCredential.mockRejectedValueOnce(
            new Error('sts down'),
        );

        await expect(
            service.getTemporaryAccess(['first.bag'], MISSION_UUID, 'user'),
        ).rejects.toThrow('sts down');
        expect(versionUpdate).toHaveBeenCalledWith(
            FileVersionEntity,
            expect.objectContaining({ state: FileState.UPLOADING }),
            expect.objectContaining({ state: FileState.CANCELED }),
        );
    });
});
