/**
 * Delay before attempt `attempt + 1`: doubles from `baseMs` up to `maxMs`,
 * and a random part spreads the tabs that lost the server at the same moment
 * (e.g. during a redeploy), so they do not all come back in step. The delay
 * lies between half and all of the exponential step.
 */
export const backoffDelay = (
    attempt: number,
    baseMs: number,
    maxMs: number,
    random: () => number = Math.random,
): number => {
    const step = Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt));
    return Math.round(step / 2 + (random() * step) / 2);
};

/** TanStack Query's `retryDelay`: 1 s, 2 s, 4 s, … up to 30 s, with jitter. */
export const queryRetryDelay = (failureCount: number): number =>
    backoffDelay(failureCount, 1000, 30_000);

/** Health checks while the API is unreachable: 5 s growing to 60 s. */
export const healthPollDelay = (attempt: number): number =>
    backoffDelay(attempt, 5000, 60_000);

interface HealthPollOptions {
    /** Resolves true once the API answered. */
    check: () => Promise<boolean>;
    delay: (attempt: number) => number;
    /** The page's document; checks wait while it is hidden. */
    document?: Pick<
        Document,
        'visibilityState' | 'addEventListener' | 'removeEventListener'
    >;
    /** Fires `online` when the browser gets a connection back. */
    window?: Pick<Window, 'addEventListener' | 'removeEventListener'>;
    /**
     * How long the API has to stay reachable before the pauses start short
     * again. Default one minute.
     */
    settleMs?: number;
}

export interface HealthPoll {
    start: () => void;
    /** The API answered: no more checks. */
    stop: () => void;
    /** Checks at once instead of waiting for the next check, if running. */
    checkNow: () => void;
}

/**
 * Checks the API with growing pauses until it answers. A hidden tab checks
 * nothing; it checks at once when it is shown again or the browser comes
 * back online, as the user may be waiting for the page right then.
 *
 * An API that is lost again soon after it answered keeps the long pauses:
 * if the health check passes but the page's own requests fail (e.g. CORS
 * lets the simple health request through but rejects the preflight of the
 * others), each recovery refetches the whole page, so those recoveries must
 * not come every few seconds.
 */
export const createHealthPoll = ({
    check,
    delay,
    document,
    window,
    settleMs = 60_000,
}: HealthPollOptions): HealthPoll => {
    let running = false;
    let attempt = 0;
    let answeredAt: number | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let checking = false;

    const isHidden = (): boolean => document?.visibilityState === 'hidden';

    const schedule = (): void => {
        clearTimeout(timer);
        timer = setTimeout(() => void tick(), delay(attempt));
    };

    const tick = async (): Promise<void> => {
        timer = undefined;
        if (!running || checking || isHidden()) return;
        checking = true;
        const answered = await check().catch(() => false);
        checking = false;
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- stop() may run during the check
        if (!running) return;
        if (answered) {
            stop();
            return;
        }
        attempt += 1;
        schedule();
    };

    const checkNow = (): void => {
        if (!running || isHidden()) return;
        clearTimeout(timer);
        void tick();
    };

    const start = (): void => {
        if (running) return;
        running = true;
        const lostSoonAfterAnswer =
            answeredAt !== undefined && Date.now() - answeredAt < settleMs;
        attempt = lostSoonAfterAnswer ? attempt + 1 : 0;
        document?.addEventListener('visibilitychange', checkNow);
        window?.addEventListener('online', checkNow);
        schedule();
    };

    const stop = (): void => {
        if (running) answeredAt = Date.now();
        running = false;
        clearTimeout(timer);
        timer = undefined;
        document?.removeEventListener('visibilitychange', checkNow);
        window?.removeEventListener('online', checkNow);
    };

    return { start, stop, checkNow };
};
