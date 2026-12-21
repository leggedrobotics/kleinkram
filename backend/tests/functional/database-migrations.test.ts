import {
    runMigrations,
    waitForMigrations,
} from '@kleinkram/backend-common/database-migrations';
import process from 'node:process';
import { DataSource, MigrationInterface, QueryRunner } from 'typeorm';
import { migrations } from '../../migration';

const TEST_DATABASE = 'kleinkram_migration_test';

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

async function executedMigrationNames(): Promise<string[]> {
    const dataSource = await connect(TEST_DATABASE).initialize();
    try {
        const rows: { name: string }[] = await dataSource.query(
            'SELECT "name" FROM "migrations"',
        );
        return rows.map((row) => row.name);
    } finally {
        await dataSource.destroy();
    }
}

describe('Database migrations at start-up', () => {
    const savedEnvironment = { ...process.env };
    let admin: DataSource;

    beforeAll(async () => {
        admin = await connect().initialize();
        await admin.query(
            `DROP DATABASE IF EXISTS "${TEST_DATABASE}" WITH (FORCE)`,
        );
        await admin.query(`CREATE DATABASE "${TEST_DATABASE}"`);

        process.env.DB_HOST = 'localhost';
        process.env.DB_DATABASE = TEST_DATABASE;
        process.env.DEV = 'false';
        delete process.env.DB_SKIP_MIGRATIONS;
    });

    afterAll(async () => {
        process.env = savedEnvironment;
        await admin.query(
            `DROP DATABASE IF EXISTS "${TEST_DATABASE}" WITH (FORCE)`,
        );
        await admin.destroy();
    });

    afterEach(() => {
        delete process.env.DB_SKIP_MIGRATIONS;
    });

    test('should run each migration once if two processes start together', async () => {
        await Promise.all([
            runMigrations(migrations, logger),
            runMigrations(migrations, logger),
        ]);

        const executed = await executedMigrationNames();
        expect(executed).toHaveLength(migrations.length);
        expect(new Set(executed).size).toBe(migrations.length);
    }, 120_000);

    test('should return from waitForMigrations if every migration has run', async () => {
        await expect(
            waitForMigrations(migrations, logger),
        ).resolves.toBeUndefined();
    });

    test('if a migration is pending, waitForMigrations should return once it has run', async () => {
        const withProbe = [...migrations, AddProbeTable1999999999999];
        let waited = false;
        const waiting = waitForMigrations(withProbe, logger).then(() => {
            waited = true;
        });

        await new Promise((resolve) => setTimeout(resolve, 1000));
        expect(waited).toBe(false);

        await runMigrations(withProbe, logger);
        await waiting;
        expect(await executedMigrationNames()).toContain(
            'AddProbeTable1999999999999',
        );
    }, 30_000);

    test('if DB_SKIP_MIGRATIONS is true, runMigrations should not run the pending migrations', async () => {
        process.env.DB_SKIP_MIGRATIONS = 'true';
        class AddSecondProbe1999999999998 extends AddProbeTable1999999999999 {
            override name = 'AddSecondProbe1999999999998';
        }
        const withSecondProbe = [...migrations, AddSecondProbe1999999999998];

        const skipped = runMigrations(withSecondProbe, logger);
        await new Promise((resolve) => setTimeout(resolve, 1000));

        expect(await executedMigrationNames()).not.toContain(
            'AddSecondProbe1999999999998',
        );

        // the operator running the migration ends the wait
        const operator = await connect(TEST_DATABASE).initialize();
        await operator.query(
            `INSERT INTO "migrations" ("timestamp", "name") VALUES (1999999999998, 'AddSecondProbe1999999999998')`,
        );
        await operator.destroy();
        await skipped;
    }, 30_000);
});
