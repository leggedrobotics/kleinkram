import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import {
    ATTACHMENT_INDEX_VERSION,
    findFilesNeedingAttachmentIndex,
    MAX_ATTACHMENT_INDEX_FAILURES,
} from '@kleinkram/backend-common/services/attachment-index-backfill';
import { FileState, FileType } from '@kleinkram/shared';
import { FindManyOptions, FindOperator, Repository } from 'typeorm';

/** Captures what the selection asks the database for. */
const findOptions = async (): Promise<FindManyOptions<FileEntity>> => {
    let captured: FindManyOptions<FileEntity> | undefined;
    const repository = {
        find: (options: FindManyOptions<FileEntity>) => {
            captured = options;
            return Promise.resolve([]);
        },
    } as unknown as Repository<FileEntity>;

    await findFilesNeedingAttachmentIndex(repository, 1000);
    if (!captured) throw new Error('find() was never called');
    return captured;
};

const versionFilter = async (): Promise<Record<string, unknown>> => {
    const options = await findOptions();
    const { activeVersion } = options.where as {
        activeVersion: Record<string, unknown>;
    };
    return activeVersion;
};

describe('findFilesNeedingAttachmentIndex', () => {
    test('should only select healthy MCAP files below the current version', async () => {
        const where = await versionFilter();

        expect(where.state).toBe(FileState.OK);
        expect(where.type).toBe(FileType.MCAP);
        const version = where.attachmentIndexVersion as FindOperator<number>;
        expect(version.type).toBe('lessThan');
        expect(version.value).toBe(ATTACHMENT_INDEX_VERSION);
    });

    test(`if a file failed ${String(MAX_ATTACHMENT_INDEX_FAILURES)} times, should no longer select it`, async () => {
        const where = await versionFilter();
        const failures = where.attachmentIndexFailures as FindOperator<number>;

        expect(MAX_ATTACHMENT_INDEX_FAILURES).toBe(3);
        expect(failures.type).toBe('lessThan');
        expect(failures.value).toBe(MAX_ATTACHMENT_INDEX_FAILURES);
    });

    test('should select files that failed less before newer files', async () => {
        const options = await findOptions();

        expect(options.order).toEqual({
            activeVersion: { attachmentIndexFailures: 'ASC' },
            createdAt: 'DESC',
        });
        expect(options.take).toBe(1000);
        // TypeORM pages over the selected columns, so the ordered ones must be among them
        expect(options.select).toEqual({
            uuid: true,
            createdAt: true,
            activeVersion: { uuid: true, attachmentIndexFailures: true },
        });
    });
});
