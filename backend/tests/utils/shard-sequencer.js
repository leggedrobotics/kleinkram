/**
 * Splits the API tests into shards of about equal run time, for
 * `jest --shard=N/K --testSequencer=./tests/utils/shard-sequencer.js` in CI.
 *
 * Jest's own sharding assigns files by a hash of their path, which ignores how
 * long a file runs; access-groups.test.ts alone takes as long as dozens of
 * other files. This sequencer packs files greedily, longest first, into the
 * shard with the least total time. Every shard sees the same file list and
 * sorts it the same way, so each file runs in exactly one shard.
 *
 * SLOW_FILES holds the files that take 5 s or more in CI, as typical values
 * over several runs (jest prints the time of such files next to PASS/FAIL).
 * Any other file counts as DEFAULT_SECONDS. An outdated list only makes the
 * shards less even; it never skips a test.
 */

const path = require('node:path');

const DEFAULT_SECONDS = 2;

const SLOW_FILES = {
    'tests/auth/access-groups/access-groups.test.ts': 65,
    'tests/files/file-version-transitions.test.ts': 20,
    'tests/files/file-versions.test.ts': 12,
    'tests/files/topic-stats.unit.test.ts': 11,
    'tests/functional/uuid-normalization.unit.test.ts': 10,
    'tests/auth/auth-flow/restrict-external-users.test.ts': 9,
    'tests/auth/missions/mission-access.test.ts': 8,
    'tests/files/file-copy.test.ts': 7,
    'tests/auth/project/project-access-escalation.test.ts': 6,
};

const relativePath = (test) =>
    path
        .relative(test.context.config.rootDir, test.path)
        .split(path.sep)
        .join('/');

const seconds = (test) => SLOW_FILES[relativePath(test)] ?? DEFAULT_SECONDS;

const longestFirst = (a, b) =>
    seconds(b) - seconds(a) ||
    relativePath(a).localeCompare(relativePath(b), 'en');

class ShardSequencer {
    shard(tests, { shardIndex, shardCount }) {
        const shards = Array.from({ length: shardCount }, () => ({
            total: 0,
            tests: [],
        }));
        for (const test of [...tests].sort(longestFirst)) {
            const emptiest = shards.reduce((least, shard) =>
                shard.total < least.total ? shard : least,
            );
            emptiest.total += seconds(test);
            emptiest.tests.push(test);
        }
        return shards[shardIndex - 1].tests;
    }

    sort(tests) {
        return [...tests].sort(longestFirst);
    }

    // CI starts without a jest cache, so there is nothing to keep or reuse.
    cacheResults() {}

    allFailedTests(tests) {
        return tests;
    }
}

module.exports = ShardSequencer;
