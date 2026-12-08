import {
    parseTumTrajectory,
    quaternionYaw,
    summarizeTumTrajectory,
    tumRecordingTimes,
    tumSpeeds,
    tumTimestampToDate,
} from '@kleinkram/shared';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import path from 'node:path';
import {
    readTumRecordingTimes,
    readTumRecordingTimesFromFile,
    readTumRecordingTimesFromUrl,
    TUM_PROBE_BYTES,
} from '../src/file-processor/helper/tum-recording-times';

const START = 1_787_732_218.25;

/** A straight drive along x at 1 m/s, sampled at 100 Hz */
const straightLine = (count: number, start = START): string =>
    Array.from({ length: count }, (_, index) => {
        const t = start + index / 100;
        return `${t.toFixed(9)} ${(index / 100).toFixed(6)} 0 0 0 0 0 1`;
    }).join('\n');

describe('TUM trajectory parsing', () => {
    test('should read every pose of a plain file', () => {
        const trajectory = parseTumTrajectory(straightLine(500));
        expect(trajectory.count).toBe(500);
        expect(trajectory.invalidLines).toBe(0);
        expect(trajectory.timestamps[0]).toBeCloseTo(START, 6);
        expect(trajectory.x[499]).toBeCloseTo(4.99, 6);
    });

    test('should skip comments and blank lines and count invalid lines', () => {
        const text = [
            '# timestamp tx ty tz qx qy qz qw',
            '',
            '1.0 0 0 0 0 0 0 1',
            '2.0 1 0 0 0 0 0',
            '3.0 abc 0 0 0 0 0 1',
            '4.0 2 0 0 0 0 0 1 extra',
            '   # indented comment',
            '5.0 3 0 0 0 0 0 1',
        ].join('\r\n');
        const trajectory = parseTumTrajectory(text);
        expect(trajectory.count).toBe(3);
        expect(trajectory.commentLines).toBe(2);
        expect(trajectory.invalidLines).toBe(2);
        expect(trajectory.firstInvalidLine).toBe(4);
        expect([...trajectory.x]).toEqual([0, 2, 3]);
    });

    test('should summarize a trajectory without poses or with one pose', () => {
        expect(summarizeTumTrajectory(parseTumTrajectory('')).duration).toBe(0);
        const single = summarizeTumTrajectory(
            parseTumTrajectory('1.0 1 2 3 0 0 0 1'),
        );
        expect(single.duration).toBe(0);
        expect(single.rate).toBeUndefined();
        expect(single.peakSpeed).toBeUndefined();
        expect(single.min).toEqual({ x: 1, y: 2, z: 3 });
    });

    test('should report rate, path length, speed and gaps', () => {
        // two seconds of driving with a 0.5 s hole in the middle
        const lines = straightLine(201).split('\n');
        const withGap = [...lines.slice(0, 100), ...lines.slice(150)];
        const summary = summarizeTumTrajectory(
            parseTumTrajectory(withGap.join('\n')),
        );
        expect(summary.rate).toBeCloseTo(100, 3);
        expect(summary.duration).toBeCloseTo(2, 6);
        expect(summary.pathLength).toBeCloseTo(2, 6);
        expect(summary.meanSpeed).toBeCloseTo(1, 6);
        expect(summary.peakSpeed).toBeCloseTo(1, 3);
        expect(summary.gaps).toBe(1);
        expect(summary.longestGap).toBeCloseTo(0.51, 6);
        expect(summary.unorderedSteps).toBe(0);
        expect(summary.nonUnitQuaternions).toBe(0);
    });

    test('should not turn timestamp jitter into speed spikes', () => {
        // 1 m/s, but every other step is written 3 ms early
        const text = Array.from({ length: 200 }, (_, index) => {
            const jitter = index % 2 === 0 ? 0 : -0.007;
            return `${String(index / 100 + jitter)} ${String(index / 100)} 0 0 0 0 0 1`;
        }).join('\n');
        const trajectory = parseTumTrajectory(text);
        const speeds = tumSpeeds(trajectory);
        expect(Math.max(...speeds.slice(10, -10))).toBeLessThan(1.2);
    });

    test('should flag repeated timestamps and quaternions of wrong length', () => {
        const summary = summarizeTumTrajectory(
            parseTumTrajectory(
                [
                    '1.0 0 0 0 0 0 0 1',
                    '1.0 0 0 0 0 0 0 2',
                    '0.5 0 0 0 0 0 0 1',
                ].join('\n'),
            ),
        );
        expect(summary.unorderedSteps).toBe(2);
        expect(summary.nonUnitQuaternions).toBe(1);
    });

    test('should compute the yaw of a rotation about z', () => {
        const half = Math.PI / 4;
        expect(quaternionYaw(0, 0, Math.sin(half), Math.cos(half))).toBeCloseTo(
            Math.PI / 2,
            9,
        );
    });
});

describe('TUM recording window', () => {
    test('should only take Unix timestamps of this century as dates', () => {
        expect(tumTimestampToDate(START)?.toISOString()).toBe(
            '2026-08-26T08:16:58.250Z',
        );
        expect(tumTimestampToDate(0)).toBeUndefined();
        expect(tumTimestampToDate(12_345.6)).toBeUndefined();
        expect(tumTimestampToDate(1e12)).toBeUndefined();
    });

    test('should skip the cut-off first line of the tail', () => {
        const text = straightLine(10);
        const tail = text.slice(-60);
        const times = tumRecordingTimes(text.slice(0, 200), tail, false);
        expect(times.startDate?.getTime()).toBe(START * 1000);
        expect(times.endDate?.getTime()).toBeCloseTo((START + 0.09) * 1000, 0);
    });

    test('should leave out the window of relative timestamps', () => {
        expect(
            tumRecordingTimes('0.0 0 0 0 0 0 0 1', '0.0 0 0 0 0 0 0 1', true),
        ).toEqual({});
    });

    test('if the timestamps are relative, should keep the length without dates', () => {
        const text = straightLine(201, 3);
        const times = tumRecordingTimes(text, text, true);
        expect(times.startDate).toBeUndefined();
        expect(times.endDate).toBeUndefined();
        expect(times.durationSeconds).toBeCloseTo(2, 6);
    });

    test('should read both ends of a file larger than the probe', async () => {
        const text = `# header\n${straightLine(4000)}\n# trailing comment\n`;
        expect(text.length).toBeGreaterThan(TUM_PROBE_BYTES * 2);
        const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'tum-'));
        try {
            const file = path.join(directory, 'trajectory.tum');
            await fs.writeFile(file, text);
            const times = await readTumRecordingTimesFromFile(file);
            expect(times.startDate?.getTime()).toBe(START * 1000);
            expect(times.endDate?.getTime()).toBeCloseTo(
                (START + 39.99) * 1000,
                0,
            );
        } finally {
            await fs.rm(directory, { recursive: true, force: true });
        }
    });

    test('should read an empty file without a window', async () => {
        const read = jest.fn();
        expect(await readTumRecordingTimes(0, read)).toEqual({});
        expect(read).not.toHaveBeenCalled();
    });
});

describe('TUM trajectory limits', () => {
    test('should not reserve memory for blank lines', () => {
        const trajectory = parseTumTrajectory(
            `1.0 0 0 0 0 0 0 1\n${'\n'.repeat(100_000)}2.0 1 0 0 0 0 0 1\n`,
        );
        expect(trajectory.count).toBe(2);
        expect(trajectory.timestamps.length).toBe(2);
        expect(trajectory.x.buffer.byteLength).toBe(16);
        expect(trajectory.firstInvalidLine).toBeUndefined();
    });

    test('should keep every pose past the initial capacity', () => {
        const trajectory = parseTumTrajectory(straightLine(5000));
        expect(trajectory.count).toBe(5000);
        expect(trajectory.x[4999]).toBeCloseTo(49.99, 6);
    });

    test('should number invalid lines after blank ones', () => {
        const trajectory = parseTumTrajectory('\n\n1.0 0 0 0 0 0 0 1\nbad');
        expect(trajectory.firstInvalidLine).toBe(4);
    });

    test('should read only the probe when the server ignores the range', async () => {
        const body = straightLine(4000);
        const cancel = jest.fn();
        const fetchMock = jest
            .spyOn(globalThis, 'fetch')
            .mockImplementation(() =>
                Promise.resolve({
                    ok: true,
                    status: 200,
                    body: {
                        getReader: () => {
                            let sent = false;
                            return {
                                read: () => {
                                    if (sent)
                                        return Promise.resolve({ done: true });
                                    sent = true;
                                    return Promise.resolve({
                                        done: false,
                                        value: Buffer.from(body),
                                    });
                                },
                                cancel: () => {
                                    cancel();
                                    return Promise.resolve();
                                },
                            };
                        },
                        cancel: () => {
                            cancel();
                            return Promise.resolve();
                        },
                    },
                } as unknown as Response),
            );
        try {
            await expect(
                readTumRecordingTimesFromUrl(
                    'http://storage/file',
                    body.length,
                ),
            ).rejects.toThrow('Range request ignored');
            expect(fetchMock).toHaveBeenCalledTimes(2);
            expect(cancel).toHaveBeenCalledTimes(2);
        } finally {
            fetchMock.mockRestore();
        }
    });
});
