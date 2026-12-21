import { randomUUID } from 'node:crypto';

/**
 * Takes the lock when it is free or already held by the same holder, and
 * sets its expiry. Renewing with it also restores a lock whose key is gone,
 * e.g. after Redis restarted.
 */
export const ACQUIRE_SCRIPT = `
local holder = redis.call('GET', KEYS[1])
if holder and holder ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2])
return 1`;

export const RELEASE_SCRIPT = `
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
return redis.call('DEL', KEYS[1])`;

/** How long a lock outlives the last renewal of its holder. */
export const LOCK_TTL_MS = 60_000;

export interface ScriptRunner {
    eval: (
        script: string,
        numberOfKeys: number,
        ...arguments_: (string | number)[]
    ) => Promise<unknown>;
}

/**
 * Runs `task` while holding the lock `key`, and returns false without running
 * it while anyone else holds the lock. Every call is a holder of its own, so
 * two runs never share a lock. The lock is renewed while the task runs and
 * expires `ttlMs` after its replica stops renewing it.
 */
export const runWithLock = async (
    client: ScriptRunner,
    key: string,
    task: () => Promise<void>,
    onLockError: (error: unknown) => void,
    ttlMs = LOCK_TTL_MS,
): Promise<boolean> => {
    const holder = randomUUID();
    const acquired = await client.eval(ACQUIRE_SCRIPT, 1, key, holder, ttlMs);
    if (acquired !== 1) return false;

    const renewal = setInterval(() => {
        client
            .eval(ACQUIRE_SCRIPT, 1, key, holder, ttlMs)
            .then((renewed) => {
                if (renewed !== 1) {
                    onLockError(
                        new Error(`Lock ${key} was taken by another run`),
                    );
                }
            })
            .catch(onLockError);
    }, ttlMs / 3);
    try {
        await task();
    } finally {
        clearInterval(renewal);
        await client.eval(RELEASE_SCRIPT, 1, key, holder).catch(onLockError);
    }
    return true;
};
