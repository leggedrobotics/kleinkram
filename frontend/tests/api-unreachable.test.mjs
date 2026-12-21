import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, mock, test } from 'node:test';
import {
    backoffDelay,
    createHealthPoll,
    queryRetryDelay,
} from 'src/services/backoff';
import {
    getLoadErrorKind,
    getPageLoadError,
} from 'src/services/error-handling';
import { connectOnlineManager } from 'src/services/online-state';
import { ref } from 'vue';

// TanStack Query schedules no timers when it finds no window, which it checks
// once on load.
globalThis.window ??= new EventTarget();
const { MutationObserver, onlineManager, QueryClient, QueryObserver } =
    await import('@tanstack/vue-query');
const { queryClientDefaults } = await import('src/services/query-client');

/** Lets pending promise callbacks run between timer ticks. */
const flush = async () => {
    for (let index = 0; index < 10; index++) await Promise.resolve();
};

/** Advances the mocked clock in steps, so chained timers fire in order. */
const advance = async (ms, step = 100) => {
    for (let elapsed = 0; elapsed < ms; elapsed += step) {
        mock.timers.tick(step);
        await flush();
    }
};

describe('Backoff delay', () => {
    test('should double the delay per attempt up to the cap', () => {
        const upper = () => 1;
        assert.deepEqual(
            [0, 1, 2, 3, 4, 5].map((attempt) =>
                backoffDelay(attempt, 5000, 60_000, upper),
            ),
            [5000, 10_000, 20_000, 40_000, 60_000, 60_000],
        );
    });

    test('should spread the delay between half and all of the step', () => {
        assert.equal(
            backoffDelay(2, 1000, 30_000, () => 0),
            2000,
        );
        assert.equal(
            backoffDelay(2, 1000, 30_000, () => 0.5),
            3000,
        );
        assert.equal(
            backoffDelay(2, 1000, 30_000, () => 1),
            4000,
        );
    });

    test('should keep query retries at most 30 seconds apart', () => {
        for (let failures = 0; failures < 20; failures++)
            assert.ok(queryRetryDelay(failures) <= 30_000);
        assert.ok(queryRetryDelay(0) <= 1000);
    });
});

describe('Health poll', () => {
    const createDocument = (visibilityState = 'visible') => {
        const target = new EventTarget();
        target.visibilityState = visibilityState;
        return target;
    };

    beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'Date'] }));
    afterEach(() => mock.timers.reset());

    test('should check with growing pauses until the API answers', async () => {
        const checks = [];
        const poll = createHealthPoll({
            check: async () => {
                checks.push(Date.now());
                return checks.length === 3;
            },
            delay: (attempt) => 1000 * 2 ** attempt,
        });
        const start = Date.now();
        poll.start();
        await advance(20_000);

        assert.deepEqual(
            checks.map((time) => time - start),
            [1000, 3000, 7000],
        );
    });

    test('should check once at a time if started again while running', async () => {
        let checks = 0;
        const poll = createHealthPoll({
            check: async () => {
                checks++;
                return false;
            },
            delay: () => 1000,
        });
        poll.start();
        poll.start();
        await advance(1000);
        poll.stop();

        assert.equal(checks, 1);
    });

    test('if the tab is hidden, should wait and check as soon as it is shown', async () => {
        const document = createDocument('hidden');
        let checks = 0;
        const poll = createHealthPoll({
            check: async () => {
                checks++;
                return false;
            },
            delay: () => 1000,
            document,
        });
        poll.start();
        await advance(10_000);
        assert.equal(checks, 0);

        document.visibilityState = 'visible';
        document.dispatchEvent(new Event('visibilitychange'));
        await flush();
        assert.equal(checks, 1);
        poll.stop();
    });

    test('if the browser comes back online, should check at once', async () => {
        const window = new EventTarget();
        let checks = 0;
        const poll = createHealthPoll({
            check: async () => {
                checks++;
                return false;
            },
            delay: () => 60_000,
            window,
        });
        poll.start();
        window.dispatchEvent(new Event('online'));
        await flush();
        assert.equal(checks, 1);
        poll.stop();
    });

    test('should send no more checks once stopped', async () => {
        const document = createDocument();
        let checks = 0;
        const poll = createHealthPoll({
            check: async () => {
                checks++;
                return false;
            },
            delay: () => 1000,
            document,
        });
        poll.start();
        await advance(1000);
        poll.stop();
        await advance(10_000);
        document.dispatchEvent(new Event('visibilitychange'));
        await flush();

        assert.equal(checks, 1);
    });

    test('if the API is lost again soon after it answered, should keep the long pauses', async () => {
        const checks = [];
        const poll = createHealthPoll({
            check: async () => {
                checks.push(Date.now());
                return false;
            },
            delay: (attempt) => 1000 * 2 ** attempt,
        });
        poll.start();
        await advance(3000);
        // the page's own requests reach the API for a moment
        poll.stop();
        await advance(10_000);
        const restartedAt = Date.now();
        poll.start();
        await advance(10_000);
        poll.stop();

        assert.equal(checks.at(-1) - restartedAt, 8000);
    });

    test('if the API stayed reachable for a minute, should start with short pauses again', async () => {
        const checks = [];
        const poll = createHealthPoll({
            check: async () => {
                checks.push(Date.now());
                return false;
            },
            delay: (attempt) => 1000 * 2 ** attempt,
        });
        poll.start();
        await advance(3000);
        poll.stop();
        await advance(60_000, 1000);
        const restartedAt = Date.now();
        poll.start();
        await advance(1000);
        poll.stop();

        assert.equal(checks.at(-1) - restartedAt, 1000);
    });

    test('should check at once when asked to', async () => {
        let checks = 0;
        const poll = createHealthPoll({
            check: async () => {
                checks++;
                return false;
            },
            delay: () => 60_000,
        });
        poll.checkNow();
        assert.equal(checks, 0);

        poll.start();
        poll.checkNow();
        await flush();
        assert.equal(checks, 1);
        poll.stop();
    });
});

describe('Page load error', () => {
    test('should be none once the page has data, even after a failed refresh', () => {
        assert.equal(
            getPageLoadError({ uuid: 'p' }, new Error('Network Error'), 'idle'),
            null,
        );
    });

    test('should be the error of a failed load', () => {
        const error = new Error('Forbidden');
        assert.equal(getPageLoadError(undefined, error, 'idle'), error);
    });

    test('if the load waits for the API, should be a network error', () => {
        const error = getPageLoadError(undefined, null, 'paused');
        assert.equal(getLoadErrorKind(error), 'network');
    });

    test('should be none while the page loads', () => {
        assert.equal(getPageLoadError(undefined, null, 'fetching'), null);
    });
});

describe('Query client while the API is unreachable', () => {
    const apiReachable = ref(true);
    const browser = new EventTarget();
    let client;

    beforeEach(() => {
        mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
        apiReachable.value = true;
        connectOnlineManager(onlineManager, apiReachable, browser);
        client = new QueryClient({ defaultOptions: queryClientDefaults });
        client.mount();
    });

    afterEach(() => {
        client.clear();
        client.unmount();
        mock.timers.reset();
    });

    test('should be offline while the API is unreachable', () => {
        apiReachable.value = false;
        assert.equal(onlineManager.isOnline(), false);
        apiReachable.value = true;
        assert.equal(onlineManager.isOnline(), true);
    });

    test('if the browser comes back online, should stay offline until the API answers', () => {
        browser.dispatchEvent(new Event('offline'));
        apiReachable.value = false;
        browser.dispatchEvent(new Event('online'));
        assert.equal(onlineManager.isOnline(), false);

        apiReachable.value = true;
        assert.equal(onlineManager.isOnline(), true);
    });

    test('if the browser goes offline, should be offline although the API was reachable', () => {
        browser.dispatchEvent(new Event('offline'));
        assert.equal(onlineManager.isOnline(), false);
        browser.dispatchEvent(new Event('online'));
        assert.equal(onlineManager.isOnline(), true);
    });

    test('should pause a polling query and resume it once the API answers', async () => {
        let fetches = 0;
        const observer = new QueryObserver(client, {
            queryKey: ['polled'],
            queryFn: async () => ++fetches,
            refetchInterval: 1000,
        });
        const unsubscribe = observer.subscribe(() => {});
        await flush();
        assert.equal(fetches, 1);

        apiReachable.value = false;
        await advance(10_000);
        assert.equal(fetches, 1);

        apiReachable.value = true;
        await advance(1000);
        assert.ok(fetches >= 2);
        unsubscribe();
    });

    test('should hold the retries of a query that lost the API until it answers', async () => {
        let fetches = 0;
        const observer = new QueryObserver(client, {
            queryKey: ['retried'],
            queryFn: async () => {
                fetches++;
                if (!apiReachable.value) throw new Error('Network Error');
                // the request that finds the server down marks it unreachable
                if (fetches === 1) {
                    apiReachable.value = false;
                    throw new Error('Network Error');
                }
                return 'data';
            },
        });
        const unsubscribe = observer.subscribe(() => {});
        await advance(60_000);
        assert.equal(fetches, 1);
        assert.equal(observer.getCurrentResult().fetchStatus, 'paused');

        apiReachable.value = true;
        await advance(100);
        assert.equal(fetches, 2);
        assert.equal(observer.getCurrentResult().data, 'data');
        unsubscribe();
    });

    test('should fail a mutation at once while the API is unreachable', async () => {
        apiReachable.value = false;
        let calls = 0;
        const observer = new MutationObserver(client, {
            mutationFn: async () => {
                calls++;
                throw new Error('Network Error');
            },
        });

        await assert.rejects(observer.mutate(), /Network Error/);
        assert.equal(calls, 1);
    });
});
