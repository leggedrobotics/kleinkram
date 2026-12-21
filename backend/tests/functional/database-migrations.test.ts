import {
    runMigrations,
    waitForMigrations,
} from '@kleinkram/backend-common/database-migrations';
import process from 'node:process';
import { DataSource, MigrationInterface, QueryRunner } from 'typeorm';
import { migrations } from '../../migration';

const TEST_DATABASE = 'kleinkram_migration_test';

/** The variables the tests set, restored after the suite. */
const ENVIRONMENT_KEYS = [
    'DB_HOST',
    'DB_DATABASE',
    'DEV',
    'DB_SKIP_MIGRATIONS',
] as const;

const logger = { info: (): void => undefined, warn: (): void => undefined };

class AddProbeTable1999999999999 implements MigrationInterface {
    name = 'AddProbeTable1999999999999';

    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query('CREATE TABLE "migration_probe" ("id" int)');
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query('DROP TABLE "migration_probe"');
    }
}

/**
 * Connects to the database of the testing stack, or with `database` to
 * another one on the same server.
 */
function connect(database = process.env.DB_DATABASE ?? ''): DataSource {
    return new DataSource({
        type: 'postgres',
        host: 'localhost',
        port: Number.parseInt(process.env.DB_PORT ?? '5432', 10),
        username: process.env.DB_USER ?? '',
        password: process.env.DB_PASSWORD ?? '',
        database,
    });
}

async function queryTestDatabase<T>(sql: string): Promise<T[]> {
    const dataSource = await connect(TEST_DATABASE).initialize();
    try {
        return (await dataSource.query(sql)) as T[];
    } finally {
        await dataSource.destroy();
    }
}

async function executedMigrationNames(): Promise<string[]> {
    const rows = await queryTestDatabase<{ name: string }>(
        'SELECT "name" FROM "migrations"',
    );
    return rows.map((row) => row.name);
}

async function probeTableExists(): Promise<boolean> {
    const [{ exists }] = await queryTestDatabase<{ exists: boolean }>(
        `SELECT to_regclass('migration_probe') IS NOT NULL AS "exists"`,
    );
    return exists;
}

function sleep(milliseconds: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

describe('Database migrations at start-up', () => {
    const savedEnvironment = new Map(
        ENVIRONMENT_KEYS.map((key) => [key, process.env[key]]),
    );
    let admin: DataSource | undefined;

    beforeAll(async () => {
        admin = await connect().initialize();
        process.env.DB_HOST = 'localhost';
        process.env.DB_DATABASE = TEST_DATABASE;
        process.env.DEV = 'false';
    });

    beforeEach(async () => {
        delete process.env.DB_SKIP_MIGRATIONS;
        await admin?.query(
            `DROP DATABASE IF EXISTS "${TEST_DATABASE}" WITH (FORCE)`,
        );
        await admin?.query(`CREATE DATABASE "${TEST_DATABASE}"`);
    });

    afterAll(async () => {
        for (const [key, value] of savedEnvironment) {
            Reflect.deleteProperty(process.env, key);
            if (value !== undefined) process.env[key] = value;
        }
        if (admin?.isInitialized) {
            await admin.query(
                `DROP DATABASE IF EXISTS "${TEST_DATABASE}" WITH (FORCE)`,
            );
            await admin.destroy();
        }
    });

    test('should run each migration once if two processes start together on an empty database', async () => {
        await Promise.all([
            runMigrations(migrations, logger),
            runMigrations(migrations, logger),
        ]);

        const executed = await executedMigrationNames();
        expect(executed).toHaveLength(migrations.length);
        expect(new Set(executed).size).toBe(migrations.length);
    }, 120_000);

    test('should return from waitForMigrations if every migration has run', async () => {
        await runMigrations([AddProbeTable1999999999999], logger);

        await expect(
            waitForMigrations([AddProbeTable1999999999999], logger),
        ).resolves.toBeUndefined();
    });

    test('if a migration is pending, waitForMigrations should return once it has run', async () => {
        let waited = false;
        const waiting = waitForMigrations(
            [AddProbeTable1999999999999],
            logger,
        ).then(() => {
            waited = true;
        });
        try {
            await sleep(1000);
            expect(waited).toBe(false);
        } finally {
            await runMigrations([AddProbeTable1999999999999], logger);
            await waiting;
        }
        expect(waited).toBe(true);
    }, 30_000);

    test('if DB_SKIP_MIGRATIONS is true, runMigrations should wait for the operator instead of migrating', async () => {
        process.env.DB_SKIP_MIGRATIONS = 'true';
        const skipped = runMigrations([AddProbeTable1999999999999], logger);
        try {
            await sleep(1000);
            expect(await probeTableExists()).toBe(false);
        } finally {
            // the operator runs the migration, which ends the wait
            delete process.env.DB_SKIP_MIGRATIONS;
            await runMigrations([AddProbeTable1999999999999], logger);
            await skipped;
        }
        expect(await probeTableExists()).toBe(true);
    }, 30_000);
});
