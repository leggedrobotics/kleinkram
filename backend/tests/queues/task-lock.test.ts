import { redis } from '@kleinkram/backend-common/consts';
import {
    ACQUIRE_SCRIPT,
    RELEASE_SCRIPT,
    runWithLock,
} from '@kleinkram/backend-common/queues/task-lock';
import { Redis } from 'ioredis';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';

const sleep = (ms: number) =>
    new Promise((resolve) => {
        setTimeout(resolve, ms);
    });

/** Runs until `finish` is called. */
const pendingTask = () => {
    const finished = new EventTarget();
    return {
        run: async () => {
            await once(finished, 'finish');
        },
        finish: () => {
            finished.dispatchEvent(new Event('finish'));
        },
    };
};

describe('Task lock in Redis', () => {
    let client: Redis;
    let key: string;

    beforeAll(() => {
        client = new Redis(redis);
    });

    beforeEach(() => {
        key = `test:task-lock:${randomUUID()}`;
    });

    afterEach(async () => {
        await client.del(key);
    });

    afterAll(async () => {
        await client.quit();
    });

    it('if another run holds the lock, should skip the task until that run finishes', async () => {
        const first = pendingTask();
        const second = jest.fn(() => Promise.resolve());

        const running = runWithLock(client, key, first.run, jest.fn());
        await sleep(20);
        const skipped = await runWithLock(client, key, second, jest.fn());
        first.finish();
        await running;
        const ran = await runWithLock(client, key, second, jest.fn());

        expect(skipped).toBe(false);
        expect(ran).toBe(true);
        expect(second).toHaveBeenCalledTimes(1);
        expect(await client.exists(key)).toBe(0);
    });

    it('if its key is deleted while the task runs, should restore it on the next renewal', async () => {
        const task = pendingTask();
        const onLockError = jest.fn();

        const running = runWithLock(client, key, task.run, onLockError, 300);
        await sleep(20);
        const holder = await client.get(key);
        await client.del(key);
        await sleep(150);
        const restored = await client.get(key);
        task.finish();
        await running;

        expect(holder).not.toBeNull();
        expect(restored).toBe(holder);
        expect(onLockError).not.toHaveBeenCalled();
    });

    it('if its holder stops renewing, should expire and let another run take it', async () => {
        await client.eval(ACQUIRE_SCRIPT, 1, key, 'stopped-replica', 100);
        const task = jest.fn(() => Promise.resolve());

        const whileHeld = await runWithLock(client, key, task, jest.fn());
        await sleep(150);
        const afterExpiry = await runWithLock(client, key, task, jest.fn());

        expect(whileHeld).toBe(false);
        expect(afterExpiry).toBe(true);
    });

    it('if someone other than the holder releases the lock, should keep it', async () => {
        await client.eval(ACQUIRE_SCRIPT, 1, key, 'holder', 10_000);

        const released = await client.eval(RELEASE_SCRIPT, 1, key, 'other');

        expect(released).toBe(0);
        expect(await client.get(key)).toBe('holder');
    });
});
