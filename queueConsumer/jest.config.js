/** @type {import('ts-jest').JestConfigWithTsJest} **/
module.exports = {
    testEnvironment: 'node',
    // Jest's default cache sits in os.tmpdir(), one folder per checkout, and nothing removes it.
    // Inside node_modules it goes away with the worktree.
    cacheDirectory: '<rootDir>/node_modules/.cache/jest',
    testMatch: ['<rootDir>/tests/**/*.test.ts'],
    transform: {
        '^.+\\.ts$': ['ts-jest', { tsconfig: 'tsconfig.json' }],
    },
    moduleNameMapper: {
        '^@/(.*)$': '<rootDir>/src/$1',
        '^@kleinkram/shared$': '<rootDir>/../packages/shared/src/index.ts',
        '^@kleinkram/shared/(.*)$': '<rootDir>/../packages/shared/src/$1',
    },
    modulePathIgnorePatterns: ['<rootDir>/dist/'],
};
