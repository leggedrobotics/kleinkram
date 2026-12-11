import { AsyncLocalStorage } from 'node:async_hooks';

/** Where the HTTP request that caused an audit event came from. */
export interface RequestOrigin {
    ipAddress: string | null;
    userAgent: string | null;
}

/** Longest user agent stored; real browsers and the CLI stay well below. */
export const MAX_USER_AGENT_LENGTH = 512;

const NO_ORIGIN: RequestOrigin = { ipAddress: null, userAgent: null };

/**
 * The audit services read the origin from here, so every event written while
 * a request is handled carries it without each call site passing it on. The
 * worker and background jobs never enter a request, so their events keep null.
 */
const storage = new AsyncLocalStorage<RequestOrigin>();

export const runWithRequestOrigin = <T>(
    origin: RequestOrigin,
    run: () => T,
): T => storage.run(origin, run);

export const currentRequestOrigin = (): RequestOrigin =>
    storage.getStore() ?? NO_ORIGIN;

/** The user agent as stored: control characters replaced, trimmed, cut to length. */
export const truncateUserAgent = (
    userAgent: string | undefined,
): string | null => {
    const cleaned = (userAgent ?? '')
        .replaceAll(/[\u0000-\u001F\u007F]/g, ' ')
        .trim();
    return cleaned === '' ? null : cleaned.slice(0, MAX_USER_AGENT_LENGTH);
};
