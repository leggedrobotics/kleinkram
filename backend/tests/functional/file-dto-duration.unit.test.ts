import { FileDto, FileVersionDto } from '@kleinkram/api-dto';
import { instanceToPlain, plainToInstance } from 'class-transformer';

// Responses are converted to their DTO a second time on the way out, from the
// DTO itself, which carries `durationSeconds` but no `recordingDurationSeconds`.
const simulationTimeFile = {
    uuid: 'b5e1c0de-0000-4000-8000-000000000001',
    filename: 'sim_run.bag',
    createdAt: new Date('2024-11-19T07:41:00Z'),
    updatedAt: new Date('2024-11-19T07:41:00Z'),
    activeVersion: {
        createdAt: new Date('2024-11-19T07:41:00Z'),
        recordingStartDate: null,
        recordingEndDate: null,
        recordingDurationSeconds: 120,
    },
};

describe('File DTO times', () => {
    test('should keep the duration of a recording without dates when converted twice', () => {
        const once = plainToInstance(FileDto, simulationTimeFile, {
            excludeExtraneousValues: true,
        });
        const twice = plainToInstance(FileDto, once, {
            excludeExtraneousValues: true,
        });

        expect(once.durationSeconds).toBe(120);
        expect(twice.durationSeconds).toBe(120);
    });

    test('should derive the duration of a version that only stored its dates', () => {
        const version = plainToInstance(
            FileVersionDto,
            {
                recordingStartDate: new Date('2024-03-14T08:00:00Z'),
                recordingEndDate: new Date('2024-03-14T08:10:00Z'),
                recordingDurationSeconds: null,
            },
            { excludeExtraneousValues: true },
        );

        expect(version.durationSeconds).toBe(600);
    });

    test('should keep the upload time of a newer version when converted again without it', () => {
        const once = plainToInstance(
            FileDto,
            {
                ...simulationTimeFile,
                activeVersion: {
                    ...simulationTimeFile.activeVersion,
                    createdAt: new Date('2024-12-01T09:00:00Z'),
                },
            },
            { excludeExtraneousValues: true },
        );
        const plain = instanceToPlain(once);
        delete plain.activeVersion;
        const withoutVersion = plainToInstance(FileDto, plain, {
            excludeExtraneousValues: true,
        });

        expect(withoutVersion.uploadedAt).toEqual(
            new Date('2024-12-01T09:00:00Z'),
        );
    });
});
