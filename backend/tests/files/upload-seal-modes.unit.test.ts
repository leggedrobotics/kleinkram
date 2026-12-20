jest.mock('@kleinkram/backend-common/environment', () => ({
    /* eslint-disable-next-line @typescript-eslint/naming-convention */
    __esModule: true,
    default: {},
}));

import { FileVersionEntity } from '@kleinkram/backend-common/entities/file/file-version.entity';
import { UploadEntity } from '@kleinkram/backend-common/entities/file/upload.entity';
import { StoragePort } from '@kleinkram/backend-common/modules/storage/types';
import { FileState } from '@kleinkram/shared';
import { ConflictException } from '@nestjs/common';
import { QueueService } from '../../src/services/queue.service';

const UPLOAD = { uuid: 'upload-1' };
const VERSION = { uuid: 'version-1', fileUuid: 'file-1' };

/**
 * A queue service over a database that holds the upload and version above,
 * and a storage that holds `objects`. Only what sealing the upload uses.
 */
const setup = (
    canRenameWithoutCopy: boolean,
    objects: Set<string>,
): {
    seal: () => Promise<void>;
    moved: jest.Mock;
    versionState: () => FileState;
} => {
    let state = FileState.UPLOADING;
    const manager = {
        query: jest
            .fn()
            .mockResolvedValue([{ activeVersionUuid: 'version-1' }]),
        findOne: jest.fn().mockResolvedValue({ ...UPLOAD, sealedAt: null }),
        findOneBy: jest.fn(() => Promise.resolve({ ...VERSION, state })),
        update: jest.fn((entity: unknown) => {
            if (entity === FileVersionEntity) state = FileState.OK;
            return Promise.resolve({ affected: 1 });
        }),
        transaction: (callback: (m: unknown) => Promise<unknown>) =>
            callback(manager),
    };
    const moved = jest.fn((source: string, target: string) => {
        objects.delete(source);
        objects.add(target);
        return Promise.resolve();
    });
    const storage = {
        canRenameWithoutCopy,
        getFileInfo: (key: string) =>
            Promise.resolve(objects.has(key) ? { size: 7 } : undefined),
        moveFile: moved,
    } as unknown as StoragePort;
    const service = Object.assign(
        Object.create(QueueService.prototype) as object,
        { fileRepository: { manager }, dataStorage: storage },
    ) as unknown as {
        sealUpload: (
            upload: UploadEntity,
            version: FileVersionEntity,
            md5: string,
        ) => Promise<void>;
    };
    return {
        seal: () =>
            service.sealUpload(
                UPLOAD as UploadEntity,
                VERSION as FileVersionEntity,
                'md5',
            ),
        moved,
        versionState: () => state,
    };
};

describe('Upload Sealing Modes', () => {
    it('if the storage renames without copying, should move the upload to the key of its version', async () => {
        const objects = new Set(['upload-1']);
        const { seal, moved, versionState } = setup(true, objects);

        await seal();

        expect(moved).toHaveBeenCalledWith('upload-1', 'version-1');
        expect(versionState()).toBe(FileState.OK);
    });

    it('if renaming would copy, should confirm the object at the key of the version without moving it', async () => {
        const objects = new Set(['version-1']);
        const { seal, moved, versionState } = setup(false, objects);

        await seal();

        expect(moved).not.toHaveBeenCalled();
        expect(versionState()).toBe(FileState.OK);
    });

    it('if renaming would copy and nothing was uploaded, should refuse the confirm', async () => {
        const { seal, versionState } = setup(false, new Set());

        await expect(seal()).rejects.toBeInstanceOf(ConflictException);
        expect(versionState()).toBe(FileState.UPLOADING);
    });
});
