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
