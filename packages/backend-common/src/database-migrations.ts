import pg from 'pg';
import { DataSource, DataSourceOptions, MigrationExecutor } from 'typeorm';
import environment from './environment';
import { ALL_ENTITIES } from './index';

export type MigrationList = NonNullable<DataSourceOptions['migrations']>;

export interface MigrationLogger {
    info(message: string): void;
    warn(message: string): void;
}

/** Key of the Postgres advisory lock held while the migrations run. */
const MIGRATION_LOCK = 'kleinkram:migrations';

const WAIT_INTERVAL_MS = 5000;
/** Logs the pending migrations every 12th check, once a minute. */
const WAIT_LOG_EVERY = 12;

async function connect(migrations: MigrationList): Promise<DataSource> {
    const dataSource = new DataSource({
        type: 'postgres',
        // TypeORM v1 loads its driver package through a dynamic `require()`
        // that webpack cannot resolve when the app is bundled.
        driver: pg,
        host: environment.DB_HOST,
        port: environment.DB_PORT,
        username: environment.DB_USER,
        password: environment.DB_PASSWORD,
        database: environment.DB_DATABASE,
        // With the entities TypeORM installs the extensions they need, such
        // as uuid-ossp, which the first migration expects.
        entities: ALL_ENTITIES,
        migrations,
        logging: ['warn', 'error'],
    });
    return dataSource.initialize();
}

async function pendingMigrationNames(
    dataSource: DataSource,
): Promise<string[]> {
    const pending = await new MigrationExecutor(
        dataSource,
    ).getPendingMigrations();
    return pending.map((migration) => migration.name);
}

/**
 * Runs the pending migrations, one process at a time. A process that finds
 * the lock taken waits for it and then finds nothing left to run.
 *
 * With `DEV=true` TypeORM synchronizes the schema with the entities, so no
 * migration runs. With `DB_SKIP_MIGRATIONS=true` the operator runs them, and
 * this waits until they have.
 */
export async function runMigrations(
    migrations: MigrationList,
    logger: MigrationLogger,
): Promise<void> {
    if (environment.DEV) {
        logger.info(
            'DEV=true: the schema follows the entities, no migration runs',
        );
        return;
    }
    if (environment.DB_SKIP_MIGRATIONS) {
        logger.info(
            'DB_SKIP_MIGRATIONS=true: waiting for the operator to run the migrations',
        );
        await waitForMigrations(migrations, logger);
        return;
    }

    const dataSource = await connect(migrations);
    const lock = dataSource.createQueryRunner();
    try {
        const [{ locked }] = (await lock.query(
            'SELECT pg_try_advisory_lock(hashtext($1)) AS "locked"',
            [MIGRATION_LOCK],
        )) as [{ locked: boolean }];
        if (!locked) {
            logger.info(
                'Another process is running the migrations, waiting for it',
            );
            await lock.query('SELECT pg_advisory_lock(hashtext($1))', [
                MIGRATION_LOCK,
            ]);
        }

        const pending = await pendingMigrationNames(dataSource);
        if (pending.length === 0) {
            logger.info('The database schema is up to date');
            return;
        }
        logger.info(
            `Running ${String(pending.length)} migration(s): ${pending.join(', ')}`,
        );
        const started = Date.now();
        await dataSource.runMigrations({ transaction: 'all' });
        logger.info(
            `Ran ${String(pending.length)} migration(s) in ${String(Date.now() - started)} ms`,
        );
    } finally {
        // The lock is held by the session: destroying the data source closes
        // its connection and releases it.
        await lock.release();
        await dataSource.destroy();
    }
}

/**
 * Returns once the database holds every migration in `migrations`. Processes
 * that never migrate call it, so that they do not start against an older
 * schema than their code expects. Migrations in the database that are missing
 * from `migrations` belong to a newer release and do not hold it up.
 */
export async function waitForMigrations(
    migrations: MigrationList,
    logger: MigrationLogger,
): Promise<void> {
    if (environment.DEV) return;

    const dataSource = await connect(migrations);
    try {
        for (let attempt = 0; ; attempt++) {
            const pending = await pendingMigrationNames(dataSource);
            if (pending.length === 0) {
                if (attempt > 0) logger.info('The pending migrations have run');
                return;
            }
            if (attempt % WAIT_LOG_EVERY === 0) {
                logger.warn(
                    `Waiting for ${String(pending.length)} pending migration(s): ${pending.join(', ')}`,
                );
            }
            await new Promise((resolve) =>
                setTimeout(resolve, WAIT_INTERVAL_MS),
            );
        }
    } finally {
        await dataSource.destroy();
    }
}
