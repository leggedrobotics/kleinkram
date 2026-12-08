import {
    EARLIEST_RECORDING_MS,
    isWallClockRecordingMs,
} from '@kleinkram/shared';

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
 * Builds the recording bounds from the raw message timestamps.
 *
 * Both bounds have to be wall-clock time for the recording to get dates, and
 * an end before the start (which some writers emit for single-message or
 * truncated recordings) is dropped. A recording whose bounds both lie before
 * the window runs in simulation time or on a clock counting from boot: it
 * keeps its length but gets no dates. Bounds on either side of the window
 * come from a stray placeholder or corrupt statistics, so they give neither.
 * A recording whose last timestamp is zero has no messages and no length.
 */
export function toRecordingTimes(
    startTimeNs: bigint | undefined,
    endTimeNs: bigint | undefined,
): RecordingTimes {
    const startDate = nanosecondsToDate(startTimeNs);
    if (startDate) {
        if (endTimeNs === undefined) return { startDate };
        const endDate = nanosecondsToDate(endTimeNs);
        if (!endDate) return {};
        return endDate < startDate
            ? { startDate }
            : {
                  startDate,
                  endDate,
                  durationSeconds: nanosecondsToSeconds(
                      endTimeNs - (startTimeNs ?? 0n),
                  ),
              };
    }

    const isBeforeWindow =
        startTimeNs !== undefined &&
        endTimeNs !== undefined &&
        endTimeNs > 0n &&
        endTimeNs >= startTimeNs &&
        Number(endTimeNs / 1_000_000n) < EARLIEST_RECORDING_MS;
    return isBeforeWindow
        ? { durationSeconds: nanosecondsToSeconds(endTimeNs - startTimeNs) }
        : {};
}

/** Exact to the microsecond, which a double keeps for over a century. */
function nanosecondsToSeconds(durationNs: bigint): number {
    return Number(durationNs / 1000n) / 1_000_000;
}
