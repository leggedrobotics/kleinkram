/**
 * Message timestamps are taken as wall-clock dates only inside this window.
 * Simulators, `use_sim_time` and clocks counting from boot write timestamps
 * near 1970; a recording dated there would stretch its mission's range over
 * decades, so such a recording keeps its duration but gets no date.
 */
export const EARLIEST_RECORDING_MS = Date.UTC(2000, 0, 1);
export const LATEST_RECORDING_MS = Date.UTC(2100, 0, 1);

export const isWallClockRecordingMs = (ms: number): boolean =>
    Number.isFinite(ms) &&
    ms >= EARLIEST_RECORDING_MS &&
    ms < LATEST_RECORDING_MS;

export interface RecordingBounds {
    startDate?: Date;
    endDate?: Date;
    durationSeconds?: number;
}

/**
 * The recording bounds of a file from its first and last timestamp, in
 * milliseconds since the epoch.
 *
 * Both bounds have to be wall-clock time for the recording to get dates, and
 * an end before the start (which some writers emit for single-message or
 * truncated recordings) is dropped. A recording whose bounds both lie before
 * the window runs in simulation time or on a clock counting from boot: it
 * keeps its length but gets no dates. Bounds on either side of the window
 * come from a stray placeholder or corrupt statistics, so they give neither.
 * A recording whose last timestamp is zero has no messages and no length.
 */
export const recordingBoundsFromMs = (
    startMs: number | undefined,
    endMs: number | undefined,
): RecordingBounds => {
    if (startMs !== undefined && isWallClockRecordingMs(startMs)) {
        const startDate = new Date(startMs);
        if (endMs === undefined) return { startDate };
        if (!isWallClockRecordingMs(endMs)) return {};
        return endMs < startMs
            ? { startDate }
            : {
                  startDate,
                  endDate: new Date(endMs),
                  durationSeconds: (endMs - startMs) / 1000,
              };
    }
    const isBeforeWindow =
        startMs !== undefined &&
        endMs !== undefined &&
        endMs > 0 &&
        endMs >= startMs &&
        endMs < EARLIEST_RECORDING_MS;
    return isBeforeWindow ? { durationSeconds: (endMs - startMs) / 1000 } : {};
};
