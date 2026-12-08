import { FileDto } from '@kleinkram/api-dto';
import { plainToInstance } from 'class-transformer';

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

describe('File DTO duration', () => {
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
});
