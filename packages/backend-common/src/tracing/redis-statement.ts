/**
 * Builds `db.query.text` for Redis spans from the command name and the keys
 * only. Values can hold anything: BullMQ passes the job data to its Lua scripts
 * as arguments, so the default serializer would put every job payload into
 * the trace.
 *
 * `eval`/`evalsha` keep the script, the key count and the keys; all other
 * commands keep their first argument, which is the key for most of them.
 */
export const serializeRedisCommand = (
    command: string,
    commandArguments: readonly unknown[],
): string => {
    const isScript = ['eval', 'evalsha'].includes(command.toLowerCase());
    const keyCount = isScript ? Number(commandArguments[1]) : 0;
    const shown = isScript
        ? 2 + (Number.isSafeInteger(keyCount) && keyCount > 0 ? keyCount : 0)
        : 1;

    const kept = commandArguments.slice(0, shown).map(String);
    const omitted = commandArguments.length - kept.length;
    return [
        command,
        ...kept,
        ...(omitted > 0 ? [`[${String(omitted)} other arguments]`] : []),
    ].join(' ');
};
