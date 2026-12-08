import { isWallClockRecordingMs } from '@kleinkram/shared';

export interface RosTime {
    sec: number;
    nsec: number;
}

/**
 * Wall-clock bounds of the messages contained in a recording, and its length.
 *
 * Every field is optional because a file may carry no usable timestamps at all
 * (an empty recording, or a format we cannot index). A recording in simulation
 * time has a length but no dates.
 */
export interface RecordingTimes {
    startDate?: Date;
    endDate?: Date;
    durationSeconds?: number;
}

export function toNanoseconds(time: RosTime | undefined): bigint | undefined {
    if (time === undefined) return undefined;
    return BigInt(time.sec) * 1_000_000_000n + BigInt(time.nsec);
}

export function getDurationSeconds(
    startTimeNs: bigint | undefined,
    endTimeNs: bigint | undefined,
): number {
    if (startTimeNs === undefined || endTimeNs === undefined) return 0;
    const durationNs = endTimeNs - startTimeNs;
    if (durationNs <= 0n) return 0;
    return Number(durationNs / 1_000_000n) / 1000;
}

/**
 * Converts a message timestamp to a `Date`, or to `undefined` when it is no
 * wall-clock time (see `isWallClockRecordingMs`).
 *
 * That covers the zero timestamp an empty recording reports (MCAP statistics
 * of a file without messages hold `messageStartTime === messageEndTime ===
 * 0n`), simulation time and clocks counting from boot, and timestamps of
 * corrupt statistics records.
 */
export function nanosecondsToDate(
    timeNs: bigint | undefined,
): Date | undefined {
    if (timeNs === undefined) return undefined;

    const ms = Number(timeNs / 1_000_000n);
    return isWallClockRecordingMs(ms) ? new Date(ms) : undefined;
}

/**
 * Builds the recording bounds from the raw message timestamps, dropping an end
 * that lies before the start (which some writers emit for single-message or
 * truncated recordings).
 *
 * The length is taken from the raw timestamps, so a recording in simulation
 * time keeps it although it gets no dates. A recording whose last timestamp is
 * zero has no messages and therefore no length.
 */
export function toRecordingTimes(
    startTimeNs: bigint | undefined,
    endTimeNs: bigint | undefined,
): RecordingTimes {
    const startDate = nanosecondsToDate(startTimeNs);
    const endDate = nanosecondsToDate(endTimeNs);
    const hasLength =
        startTimeNs !== undefined &&
        endTimeNs !== undefined &&
        endTimeNs > 0n &&
        endTimeNs >= startTimeNs;

    return {
        ...(startDate ? { startDate } : {}),
        ...(endDate && !(startDate && endDate < startDate) ? { endDate } : {}),
        ...(hasLength
            ? { durationSeconds: nanosecondsToSeconds(endTimeNs - startTimeNs) }
            : {}),
    };
}

/** Exact to the microsecond, which a double keeps for over a century. */
function nanosecondsToSeconds(durationNs: bigint): number {
    return Number(durationNs / 1000n) / 1_000_000;
}
