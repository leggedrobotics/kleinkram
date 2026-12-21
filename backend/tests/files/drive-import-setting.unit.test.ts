import {
    DRIVE_IMPORT_DISABLED_MESSAGE,
    QueueService,
} from '@/services/queue.service';
import { DriveCreate } from '@kleinkram/api-dto';
import { UserEntity } from '@kleinkram/backend-common/entities/user/user.entity';
import environment from '@kleinkram/backend-common/environment';
import { FileJob } from '@kleinkram/backend-common/queues/contracts';
import { FileLocation, QueueState } from '@kleinkram/shared';
import { ForbiddenException } from '@nestjs/common';

const FILE_ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz012345';
const DRIVE_URL = `https://drive.google.com/file/d/${FILE_ID}/view`;

/** Only the parts `importFromDrive` uses. */
const setup = () => {
    const mission = { uuid: 'mission' };
    const creator = { uuid: 'user' };
    const add = jest.fn(() => Promise.resolve());
    const save = jest.fn((entry: object) =>
        Promise.resolve({ ...entry, uuid: 'queue-entry' }),
    );
    const findMission = jest.fn(() => Promise.resolve(mission));
    const service = Object.assign(
        Object.create(QueueService.prototype) as object,
        {
            fileQueue: { add },
            missionRepository: { findOneOrFail: findMission },
            queueRepository: { save, create: (entry: object) => entry },
            userService: { findOneByUUID: () => Promise.resolve(creator) },
        },
    ) as unknown as QueueService;
    return { service, add, save, findMission, mission, creator };
};

const importFile = (service: QueueService): Promise<void> =>
    service.importFromDrive(
        { missionUUID: 'mission', driveURL: DRIVE_URL } as DriveCreate,
        { uuid: 'user' } as UserEntity,
    );

describe('Google Drive Import Setting', () => {
    const original = process.env;

    afterEach(() => {
        process.env = original;
    });

    it.each([
        [undefined, false],
        ['', false],
        ['false', false],
        ['true', true],
    ])(
        'should read GOOGLE_DRIVE_IMPORT_ENABLED=%p as %p',
        (value, expected) => {
            process.env = { ...original, GOOGLE_DRIVE_IMPORT_ENABLED: value };

            expect(environment.GOOGLE_DRIVE_IMPORT_ENABLED).toBe(expected);
        },
    );

    test('should refuse a value that is not a boolean', () => {
        process.env = { ...original, GOOGLE_DRIVE_IMPORT_ENABLED: 'yes' };

        expect(() => environment.GOOGLE_DRIVE_IMPORT_ENABLED).toThrow(
            /GOOGLE_DRIVE_IMPORT_ENABLED/,
        );
    });

    test('if the import is disabled, should refuse it with 403 and queue nothing', async () => {
        process.env = { ...original, GOOGLE_DRIVE_IMPORT_ENABLED: 'false' };
        const { service, add, save, findMission } = setup();

        const result = importFile(service);

        await expect(result).rejects.toThrow(ForbiddenException);
        await expect(result).rejects.toThrow(DRIVE_IMPORT_DISABLED_MESSAGE);
        expect(findMission).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
        expect(add).not.toHaveBeenCalled();
    });

    test('if the import is enabled, should queue the file', async () => {
        process.env = { ...original, GOOGLE_DRIVE_IMPORT_ENABLED: 'true' };
        const { service, add, save, mission, creator } = setup();

        await importFile(service);

        expect(save).toHaveBeenCalledWith(
            expect.objectContaining({
                identifier: FILE_ID,
                state: QueueState.AWAITING_PROCESSING,
                location: FileLocation.DRIVE,
                mission,
                creator,
            }),
        );
        expect(add).toHaveBeenCalledWith(
            FileJob.PROCESS_DRIVE_FILE,
            { queueUuid: 'queue-entry' },
            undefined,
        );
    });
});
