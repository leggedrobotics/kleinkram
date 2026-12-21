import env from '@kleinkram/backend-common/environment';

describe('Numeric environment variables', () => {
    const saved = process.env.DB_POOL_SIZE;

    afterEach(() => {
        if (saved === undefined) delete process.env.DB_POOL_SIZE;
        else process.env.DB_POOL_SIZE = saved;
    });

    test.each(['1,000', '10 connections', '5s', '0x', 'Infinity'])(
        'if the value is %p, should refuse it and name the variable',
        (value) => {
            process.env.DB_POOL_SIZE = value;
            expect(() => env.DB_POOL_SIZE).toThrow('DB_POOL_SIZE');
        },
    );

    test.each([
        ['20', 20],
        [' 20 ', 20],
        ['20\r', 20],
    ])('if the value is %p, should read it as %p', (value, expected) => {
        process.env.DB_POOL_SIZE = value;
        expect(env.DB_POOL_SIZE).toBe(expected);
    });
});
