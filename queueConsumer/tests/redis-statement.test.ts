import { serializeRedisCommand } from '@kleinkram/backend-common/tracing/redis-statement';

describe('Redis Statement Serializer', () => {
    test('should keep script, key count and keys of evalsha, but not the job data', () => {
        const statement = serializeRedisCommand('evalsha', [
            '27ea40f2',
            2,
            'bull:trigger-queue:wait',
            'bull:trigger-queue:id',
            'fileEvent',
            '{"fileUuid":"47eed8e8","event":"CORRUPTED"}',
        ]);

        expect(statement).toBe(
            'evalsha 27ea40f2 2 bull:trigger-queue:wait bull:trigger-queue:id [2 other arguments]',
        );
    });

    test('should keep only the key of other commands', () => {
        expect(
            serializeRedisCommand('set', ['session:1', 'secret', 'EX', 60]),
        ).toBe('set session:1 [3 other arguments]');
        expect(serializeRedisCommand('get', ['session:1'])).toBe(
            'get session:1',
        );
        expect(serializeRedisCommand('multi', [])).toBe('multi');
    });

    test('should not trust a malformed key count', () => {
        expect(serializeRedisCommand('eval', ['return 1', 'x', 'value'])).toBe(
            'eval return 1 x [1 other arguments]',
        );
    });
});
