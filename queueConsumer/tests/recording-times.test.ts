import { recordingBoundsFromMs } from '@kleinkram/shared';
import { recordingTimeColumns } from '../src/file-processor/handlers/abstract-metadata.service';
import {
    nanosecondsToDate,
    toRecordingTimes,
} from '../src/file-processor/handlers/time';

jest.mock('../src/logger', () => ({
    /* eslint-disable-next-line @typescript-eslint/naming-convention */
    __esModule: true,
    default: { warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const ns = (iso: string): bigint => BigInt(Date.parse(iso)) * 1_000_000n;
const SECOND = 1_000_000_000n;

describe('Recording Times', () => {
    test('should take a timestamp inside the window as a date', () => {
        expect(nanosecondsToDate(ns('2024-03-14T08:12:04.000Z'))).toEqual(
            new Date('2024-03-14T08:12:04.000Z'),
        );
    });

    test.each([
        ['zero', 0n],
        ['simulation time', 5n * SECOND],
        ['a clock counting from boot', 86_400n * SECOND],
        ['the last instant before 2000', ns('2000-01-01T00:00:00.000Z') - 1n],
        ['2100', ns('2100-01-01T00:00:00.000Z')],
        ['a corrupt statistics record', 2n ** 64n - 1n],
    ])('if the timestamp is %s, should give no date', (_, timeNs) => {
        expect(nanosecondsToDate(timeNs)).toBeUndefined();
    });

    test('should take 2000-01-01 as the earliest date', () => {
        expect(nanosecondsToDate(ns('2000-01-01T00:00:00.000Z'))).toEqual(
            new Date('2000-01-01T00:00:00.000Z'),
        );
    });

    test('should give dates and length of a wall-clock recording', () => {
        expect(
            toRecordingTimes(
                ns('2024-03-14T08:12:04.000Z'),
                ns('2024-03-14T08:30:46.500Z'),
            ),
        ).toEqual({
            startDate: new Date('2024-03-14T08:12:04.000Z'),
            endDate: new Date('2024-03-14T08:30:46.500Z'),
            durationSeconds: 1122.5,
        });
    });

    test('if a recording is in simulation time, should give its length without dates', () => {
        expect(toRecordingTimes(5n * SECOND, 125n * SECOND)).toEqual({
            durationSeconds: 120,
        });
    });

    test('if a recording starts at zero, should still give its length', () => {
        expect(toRecordingTimes(0n, 2n * SECOND + 500_000n)).toEqual({
            durationSeconds: 2.0005,
        });
    });

    test('if a recording has no messages, should give nothing', () => {
        expect(toRecordingTimes(0n, 0n)).toEqual({});
        expect(toRecordingTimes(undefined, undefined)).toEqual({});
    });

    test('if the end lies before the start, should drop the end and the length', () => {
        expect(
            toRecordingTimes(
                ns('2024-03-14T08:12:04.000Z'),
                ns('2024-03-14T08:00:00.000Z'),
            ),
        ).toEqual({ startDate: new Date('2024-03-14T08:12:04.000Z') });
    });

    test('if a placeholder at zero precedes wall-clock messages, should give nothing', () => {
        expect(toRecordingTimes(0n, ns('2024-03-14T08:00:00.000Z'))).toEqual(
            {},
        );
    });

    test('if a corrupt end follows a wall-clock start, should give nothing', () => {
        expect(
            toRecordingTimes(ns('2024-03-14T08:00:00.000Z'), 2n ** 64n - 1n),
        ).toEqual({});
    });

    test('if log bounds lie before the window, should give the length without dates', () => {
        expect(recordingBoundsFromMs(1000, 61_000)).toEqual({
            durationSeconds: 60,
        });
    });

    test('if log bounds lie on either side of the window, should give nothing', () => {
        expect(
            recordingBoundsFromMs(
                Date.parse('1980-01-06T00:00:00Z'),
                Date.parse('2024-03-14T08:00:00Z'),
            ),
        ).toEqual({});
    });

    test('should write the length also without dates', () => {
        expect(recordingTimeColumns({ durationSeconds: 120 })).toEqual({
            recordingDurationSeconds: 120,
        });
    });

    test('should write the dates and the length of a wall-clock recording', () => {
        const startDate = new Date('2024-03-14T08:12:04.000Z');
        const endDate = new Date('2024-03-14T08:30:46.000Z');
        expect(
            recordingTimeColumns({ startDate, endDate, durationSeconds: 1122 }),
        ).toEqual({
            date: startDate,
            recordingStartDate: startDate,
            recordingEndDate: endDate,
            recordingDurationSeconds: 1122,
        });
    });
});
