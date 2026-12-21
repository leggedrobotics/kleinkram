/** Takes the lock when it is free or already held by the same holder. */
export const ACQUIRE_SCRIPT = `
local holder = redis.call('GET', KEYS[1])
if holder and holder ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2])
return 1`;

export const RENEW_SCRIPT = `
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
return redis.call('PEXPIRE', KEYS[1], ARGV[2])`;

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
 * Runs `task` while `holder` holds the lock `key`, and returns false without
 * running it while another holder has the lock. The holder renews the lock
 * while the task runs, so a lock expires only after its replica stops.
 */
export const runWithLock = async (
    client: ScriptRunner,
    key: string,
    holder: string,
    task: () => Promise<void>,
    onLockError: (error: unknown) => void,
): Promise<boolean> => {
    const acquired = await client.eval(
        ACQUIRE_SCRIPT,
        1,
        key,
        holder,
        LOCK_TTL_MS,
    );
    if (acquired !== 1) return false;

    const renewal = setInterval(() => {
        client
            .eval(RENEW_SCRIPT, 1, key, holder, LOCK_TTL_MS)
            .catch(onLockError);
    }, LOCK_TTL_MS / 3);
    try {
        await task();
    } finally {
        clearInterval(renewal);
        await client.eval(RELEASE_SCRIPT, 1, key, holder).catch(onLockError);
    }
    return true;
};
