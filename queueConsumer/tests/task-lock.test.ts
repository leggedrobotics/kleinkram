import {
    ACQUIRE_SCRIPT,
    LOCK_TTL_MS,
    RELEASE_SCRIPT,
    runWithLock,
    ScriptRunner,
} from '@kleinkram/backend-common/queues/task-lock';

const KEY = 'bullmq:maintenance:lock-task';

/** A Redis with the lock scripts; `task-lock.test.ts` in the backend runs the real Lua. */
const fakeRedis = () => {
    const holders = new Map<string, string>();
    const runner = {
        eval: jest.fn(
            (
                script: string,
                _keys: number,
                ...arguments_: (string | number)[]
            ): Promise<unknown> => {
                const [key, holder] = arguments_.map(String);
                const current = holders.get(key);
                if (script === ACQUIRE_SCRIPT) {
                    if (current !== undefined && current !== holder) {
                        return Promise.resolve(0);
                    }
                    holders.set(key, holder);
                    return Promise.resolve(1);
                }
                if (script === RELEASE_SCRIPT && current === holder) {
                    holders.delete(key);
                    return Promise.resolve(1);
                }
                return Promise.resolve(0);
            },
        ),
    };
    return { runner, holders };
};

const acquireCalls = (runner: { eval: jest.Mock }) =>
    runner.eval.mock.calls.filter(([script]) => script === ACQUIRE_SCRIPT)
        .length;

describe('Task lock', () => {
    afterEach(() => {
        jest.useRealTimers();
    });

    it('should run the task and release the lock afterwards', async () => {
        const { runner, holders } = fakeRedis();
        const task = jest.fn(() => Promise.resolve());

        const ran = await runWithLock(runner, KEY, task, jest.fn());

        expect(ran).toBe(true);
        expect(task).toHaveBeenCalledTimes(1);
        expect(holders.has(KEY)).toBe(false);
    });

    it('if another run holds the lock, should not run the task', async () => {
        const { runner, holders } = fakeRedis();
        holders.set(KEY, 'other-run');
        const task = jest.fn(() => Promise.resolve());

        const ran = await runWithLock(runner, KEY, task, jest.fn());

        expect(ran).toBe(false);
        expect(task).not.toHaveBeenCalled();
        expect(holders.get(KEY)).toBe('other-run');
    });

    it('should renew the lock a third of its lifetime apart while the task runs', async () => {
        jest.useFakeTimers();
        const { runner } = fakeRedis();
        const task = () =>
            new Promise<void>((resolve) => {
                setTimeout(resolve, LOCK_TTL_MS + 1);
            });

        const run = runWithLock(runner, KEY, task, jest.fn());
        await jest.advanceTimersByTimeAsync(LOCK_TTL_MS + 1);
        await run;

        const renewals = acquireCalls(runner) - 1;
        expect(renewals).toBe(3);
    });

    it('if another run took the lock, should report it on the next renewal', async () => {
        jest.useFakeTimers();
        const { runner, holders } = fakeRedis();
        const onLockError = jest.fn();
        const task = () =>
            new Promise<void>((resolve) => {
                setTimeout(resolve, LOCK_TTL_MS / 2);
            });

        const run = runWithLock(runner, KEY, task, onLockError);
        await jest.advanceTimersByTimeAsync(1);
        holders.set(KEY, 'other-run');
        await jest.advanceTimersByTimeAsync(LOCK_TTL_MS / 2);
        await run;

        expect(onLockError).toHaveBeenCalledWith(
            expect.objectContaining({
                message: `Lock ${KEY} was taken by another run`,
            }),
        );
        expect(holders.get(KEY)).toBe('other-run');
    });

    it('if Redis rejects a renewal, should report it and keep the task running', async () => {
        jest.useFakeTimers();
        const { runner } = fakeRedis();
        const onLockError = jest.fn();
        const task = jest.fn(
            () =>
                new Promise<void>((resolve) => {
                    setTimeout(resolve, LOCK_TTL_MS / 2);
                }),
        );

        const run = runWithLock(runner, KEY, task, onLockError);
        await jest.advanceTimersByTimeAsync(1);
        runner.eval.mockRejectedValueOnce(new Error('connection lost'));
        await jest.advanceTimersByTimeAsync(LOCK_TTL_MS / 2);

        await expect(run).resolves.toBe(true);
        expect(onLockError).toHaveBeenCalledWith(
            expect.objectContaining({ message: 'connection lost' }),
        );
    });

    it('if the task fails, should release the lock and pass on the error of the task', async () => {
        const { runner, holders } = fakeRedis();
        const onLockError = jest.fn();

        await expect(
            runWithLock(
                runner,
                KEY,
                () => Promise.reject(new Error('task failed')),
                onLockError,
            ),
        ).rejects.toThrow('task failed');

        expect(holders.has(KEY)).toBe(false);
        expect(onLockError).not.toHaveBeenCalled();
    });

    it('if the release fails, should report it and still pass on the error of the task', async () => {
        const { runner } = fakeRedis();
        const onLockError = jest.fn();
        const failingRelease: ScriptRunner = {
            eval: (script, numberOfKeys, ...arguments_) =>
                script === RELEASE_SCRIPT
                    ? Promise.reject(new Error('release failed'))
                    : runner.eval(script, numberOfKeys, ...arguments_),
        };

        await expect(
            runWithLock(
                failingRelease,
                KEY,
                () => Promise.reject(new Error('task failed')),
                onLockError,
            ),
        ).rejects.toThrow('task failed');

        expect(onLockError).toHaveBeenCalledWith(
            expect.objectContaining({ message: 'release failed' }),
        );
    });
});
