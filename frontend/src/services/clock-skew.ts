import type { RawAxiosResponseHeaders } from 'axios';
import { computed, ref } from 'vue';

/**
 * S3 rejects a signed request whose time differs from the server's by more
 * than 15 minutes (`RequestTimeTooSkewed`), so uploads fail on a machine whose
 * clock is off by more than that.
 */
const MAX_CLOCK_SKEW_MS = 15 * 60 * 1000;

export const CLOCK_OUT_OF_SYNC_MESSAGE = 'System clock is out of sync.';

/**
 * Server time minus local time, read from the `Date` header of the last API
 * response; undefined until a response with that header arrived.
 */
const clockOffsetMs = ref<number | undefined>(undefined);

/** Records the offset between the local clock and the API's `Date` header */
export const recordServerDate = (headers: RawAxiosResponseHeaders): void => {
    const date = headers.date;
    if (typeof date !== 'string') return;
    const serverTime = Date.parse(date);
    if (Number.isNaN(serverTime)) return;
    clockOffsetMs.value = serverTime - Date.now();
};

/** Whether the local clock is too far off for S3 to accept uploads */
export const isClockOutOfSync = computed(
    () =>
        clockOffsetMs.value !== undefined &&
        Math.abs(clockOffsetMs.value) > MAX_CLOCK_SKEW_MS,
);

/** Whether S3 rejected a request because the local clock is off */
export const isClockSkewError = (error: unknown): boolean =>
    error instanceof Error && error.name === 'RequestTimeTooSkewed';
