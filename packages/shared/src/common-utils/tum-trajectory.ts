/**
 * Reading of TUM trajectory files (`.tum`), as defined by the TUM RGB-D
 * benchmark: one pose per line, `timestamp tx ty tz qx qy qz qw`, separated by
 * spaces. The timestamp is in seconds, the position in metres and the
 * orientation a unit quaternion. Lines starting with `#` are comments.
 *
 * Shared by the queue consumer, which reads the recording window at upload,
 * and the frontend, which draws the trajectory.
 */

import {
    EARLIEST_RECORDING_MS,
    isWallClockRecordingMs,
} from './recording-window';

export interface TumTrajectory {
    /** Seconds, as written in the file */
    timestamps: Float64Array;
    x: Float64Array;
    y: Float64Array;
    z: Float64Array;
    qx: Float64Array;
    qy: Float64Array;
    qz: Float64Array;
    qw: Float64Array;
    /** Number of poses, the length of every array above */
    count: number;
    commentLines: number;
    /** Lines that are neither blank, a comment nor a pose */
    invalidLines: number;
    /** 1-based number of the first invalid line */
    firstInvalidLine?: number;
}

/** The numbers of a pose line, in file order */
export type TumPoseValues = [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
];

/**
 * Reads one line: the pose it holds, `'skip'` for a blank or comment line, or
 * `undefined` for a line that is not a pose. Extra columns are ignored, the
 * same as the upload check does.
 */
export const parseTumLine = (
    line: string,
): TumPoseValues | 'skip' | undefined => {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) return 'skip';

    const parts = trimmed.split(/\s+/);
    if (parts.length < 8) return undefined;

    const values: number[] = [];
    for (let index = 0; index < 8; index++) {
        // `Number` rejects trailing garbage that `parseFloat` would accept
        const value = Number(parts[index]);
        if (!Number.isFinite(value)) return undefined;
        values.push(value);
    }
    return values as TumPoseValues;
};

/** Poses the column arrays of {@link parseTumTrajectory} first make room for */
const INITIAL_CAPACITY = 1024;

export const parseTumTrajectory = (text: string): TumTrajectory => {
    // the columns grow with the poses found, not with the lines: a file of
    // blank lines must not reserve memory for poses it does not hold
    let capacity = INITIAL_CAPACITY;
    let columns = Array.from(
        { length: 8 },
        () => new Float64Array(capacity),
    ) as Float64Array[];

    let count = 0;
    let commentLines = 0;
    let invalidLines = 0;
    let firstInvalidLine: number | undefined;

    // walk the lines without splitting, which would hold all of them at once
    let lineNumber = 0;
    let lineStart = 0;
    while (lineStart <= text.length) {
        const newline = text.indexOf('\n', lineStart);
        const lineEnd = newline === -1 ? text.length : newline;
        const line = text.slice(lineStart, lineEnd);
        lineStart = lineEnd + 1;
        lineNumber++;

        const pose = parseTumLine(line);
        if (pose === 'skip') {
            if (line.trimStart().startsWith('#')) commentLines++;
            continue;
        }
        if (pose === undefined) {
            invalidLines++;
            firstInvalidLine ??= lineNumber;
            continue;
        }
        if (count === capacity) {
            capacity *= 2;
            columns = columns.map((column) => {
                const grown = new Float64Array(capacity);
                grown.set(column);
                return grown;
            });
        }
        for (let column = 0; column < 8; column++) {
            (columns[column] as Float64Array)[count] = pose[column] ?? 0;
        }
        count++;
    }

    const [timestamps, x, y, z, qx, qy, qz, qw] = columns.map((column) =>
        column.slice(0, count),
    ) as [
        Float64Array,
        Float64Array,
        Float64Array,
        Float64Array,
        Float64Array,
        Float64Array,
        Float64Array,
        Float64Array,
    ];

    return {
        timestamps,
        x,
        y,
        z,
        qx,
        qy,
        qz,
        qw,
        count,
        commentLines,
        invalidLines,
        ...(firstInvalidLine === undefined ? {} : { firstInvalidLine }),
    };
};

/**
 * The wall-clock time of a TUM timestamp, or `undefined` when it is not one.
 *
 * The format leaves the time base open: recorders write Unix time, but
 * simulators and many datasets start at zero or at the time since boot. Only a
 * timestamp that falls into this century is taken as a date.
 */
export const tumTimestampToDate = (seconds: number): Date | undefined => {
    const ms = seconds * 1000;
    return isWallClockRecordingMs(ms) ? new Date(ms) : undefined;
};

/** Timestamp of the first pose among `lines`, searching from the end if `fromEnd` */
const firstTimestamp = (
    lines: string[],
    fromEnd = false,
): number | undefined => {
    for (let offset = 0; offset < lines.length; offset++) {
        const index = fromEnd ? lines.length - 1 - offset : offset;
        const pose = parseTumLine(lines[index] ?? '');
        if (pose !== 'skip' && pose !== undefined) return pose[0];
    }
    return undefined;
};

/**
 * The recording window of a TUM file from its first and last bytes, so that
 * a large file need not be read in full.
 *
 * @param head the start of the file
 * @param tail the end of the file
 * @param tailIsWholeFile whether `tail` starts at the beginning of the file;
 * otherwise its first line is a fragment and skipped
 */
export const tumRecordingTimes = (
    head: string,
    tail: string,
    tailIsWholeFile: boolean,
): { startDate?: Date; endDate?: Date; durationSeconds?: number } => {
    const start = firstTimestamp(head.split('\n'));
    const tailLines = tail.split('\n');
    if (!tailIsWholeFile) tailLines.shift();
    const end = firstTimestamp(tailLines, true);

    const startDate =
        start === undefined ? undefined : tumTimestampToDate(start);
    if (startDate) {
        if (end === undefined) return { startDate };
        const endDate = tumTimestampToDate(end);
        if (!endDate) return {};
        return endDate < startDate
            ? { startDate }
            : { startDate, endDate, durationSeconds: end - (start ?? 0) };
    }
    // the same rules as for bags and MCAPs: simulation time keeps its length,
    // bounds on either side of the window give nothing
    const isBeforeWindow =
        start !== undefined &&
        end !== undefined &&
        end > 0 &&
        end >= start &&
        end * 1000 < EARLIEST_RECORDING_MS;
    return isBeforeWindow ? { durationSeconds: end - start } : {};
};

export interface TumTrajectorySummary {
    /** Last minus first timestamp, in seconds */
    duration: number;
    /** Poses per second, from the median step between timestamps */
    rate: number | undefined;
    /** Steps longer than {@link TUM_GAP_FACTOR} times the median step */
    gaps: number;
    longestGap: number;
    /** Steps where the timestamp repeats or goes back */
    unorderedSteps: number;
    /** Metres travelled along the path */
    pathLength: number;
    meanSpeed: number | undefined;
    /** Highest of {@link tumSpeeds} */
    peakSpeed: number | undefined;
    min: { x: number; y: number; z: number };
    max: { x: number; y: number; z: number };
    /** Poses whose quaternion is not of unit length */
    nonUnitQuaternions: number;
}

/** How much longer than the usual step a step has to be to count as a gap. */
export const TUM_GAP_FACTOR = 3;

/** Deviation from 1 that a quaternion norm may have and still count as unit. */
const QUATERNION_NORM_TOLERANCE = 1e-3;

/**
 * Speed at every pose in m/s, measured over a window of at least
 * `windowSeconds` around it. Neighbouring poses are often only milliseconds
 * apart, and the jitter of their timestamps would otherwise turn into speed
 * spikes far above anything the platform drove.
 */
export const tumSpeeds = (
    trajectory: TumTrajectory,
    windowSeconds = 0.1,
): Float64Array => {
    const { timestamps: t, x, y, z, count } = trajectory;
    const speeds = new Float64Array(count);
    const half = windowSeconds / 2;
    let from = 0;
    let to = 0;
    for (let index = 0; index < count; index++) {
        const time = t[index] as number;
        while (from < index && (t[from + 1] as number) <= time - half) from++;
        while (to < count - 1 && (t[to] as number) < time + half) to++;
        const dt = (t[to] as number) - (t[from] as number);
        speeds[index] =
            dt > 0
                ? Math.hypot(
                      (x[to] as number) - (x[from] as number),
                      (y[to] as number) - (y[from] as number),
                      (z[to] as number) - (z[from] as number),
                  ) / dt
                : 0;
    }
    return speeds;
};

const median = (values: number[]): number | undefined => {
    if (values.length === 0) return undefined;
    // a typed array sorts by value, not as strings; `toSorted` is not in
    // the library this package targets
    // eslint-disable-next-line unicorn/no-array-sort
    const sorted = Float64Array.from(values).sort();
    return sorted[Math.floor(sorted.length / 2)];
};

export const summarizeTumTrajectory = (
    trajectory: TumTrajectory,
): TumTrajectorySummary => {
    const { timestamps: t, x, y, z, qx, qy, qz, qw, count } = trajectory;

    const steps: number[] = [];
    let unorderedSteps = 0;
    let pathLength = 0;
    for (let index = 1; index < count; index++) {
        const dt = (t[index] as number) - (t[index - 1] as number);
        if (dt <= 0) unorderedSteps++;
        else steps.push(dt);
        pathLength += Math.hypot(
            (x[index] as number) - (x[index - 1] as number),
            (y[index] as number) - (y[index - 1] as number),
            (z[index] as number) - (z[index - 1] as number),
        );
    }

    const medianStep = median(steps);
    let gaps = 0;
    let longestGap = 0;
    if (medianStep !== undefined) {
        for (const step of steps) {
            if (step > medianStep * TUM_GAP_FACTOR) {
                gaps++;
                longestGap = Math.max(longestGap, step);
            }
        }
    }

    const min = { x: Infinity, y: Infinity, z: Infinity };
    const max = { x: -Infinity, y: -Infinity, z: -Infinity };
    let nonUnitQuaternions = 0;
    for (let index = 0; index < count; index++) {
        const px = x[index] as number;
        const py = y[index] as number;
        const pz = z[index] as number;
        min.x = Math.min(min.x, px);
        min.y = Math.min(min.y, py);
        min.z = Math.min(min.z, pz);
        max.x = Math.max(max.x, px);
        max.y = Math.max(max.y, py);
        max.z = Math.max(max.z, pz);
        const norm = Math.hypot(
            qx[index] as number,
            qy[index] as number,
            qz[index] as number,
            qw[index] as number,
        );
        if (Math.abs(norm - 1) > QUATERNION_NORM_TOLERANCE)
            nonUnitQuaternions++;
    }

    const duration =
        count > 1 ? (t[count - 1] as number) - (t[0] as number) : 0;
    let peakSpeed: number | undefined;
    if (count > 1) {
        peakSpeed = 0;
        for (const speed of tumSpeeds(trajectory)) {
            peakSpeed = Math.max(peakSpeed, speed);
        }
    }

    return {
        duration,
        rate: medianStep ? 1 / medianStep : undefined,
        gaps,
        longestGap,
        unorderedSteps,
        pathLength,
        meanSpeed: duration > 0 ? pathLength / duration : undefined,
        peakSpeed,
        min,
        max,
        nonUnitQuaternions,
    };
};

/**
 * Heading in radians: the rotation about the z axis, from a quaternion in the
 * TUM order (x, y, z, w).
 */
export const quaternionYaw = (
    qx: number,
    qy: number,
    qz: number,
    qw: number,
): number => Math.atan2(2 * (qw * qz + qx * qy), 1 - 2 * (qy * qy + qz * qz));
