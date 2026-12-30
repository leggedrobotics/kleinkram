import { waitForMigrations } from '@kleinkram/backend-common/database-migrations';
import environment from '@kleinkram/backend-common/environment';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ActionManagerService } from './actions/services/action-manager.service';
// The API runs the migrations; the worker only needs to know which ones its
// code expects.
import { migrations } from '../../backend/migration';
import { AppModule } from './app.module';
import logger, { NestLoggerWrapper } from './logger';
import { flushTraces } from './tracing';

let app: INestApplication | undefined;

// The worker exits right away on SIGTERM instead of closing the app: closing
// the queues would wait for running actions, which can take hours. The `finally`
// that revokes an action's API key therefore never runs, so revoke the keys
// of the running actions here before exiting.
process.once('SIGTERM', () => {
    void (async (): Promise<void> => {
        try {
            await app?.get(ActionManagerService).revokeLiveKeys();
        } catch (error: unknown) {
            logger.error(
                `Failed to revoke action API keys on shutdown: ${String(error)}`,
            );
        }
        await flushTraces();
        process.exit(0);
    })();
});

async function bootstrap(): Promise<void> {
    // Read before any upload so that an invalid value stops the worker here,
    // instead of failing each MCAP it processes as if the file were damaged.
    logger.info(
        `MCAP summary read timeout: ${String(environment.MCAP_SUMMARY_READ_TIMEOUT_MS / 1000)} s`,
    );
    await waitForMigrations(migrations, logger);
    const instance = await NestFactory.create(AppModule, {
        logger: new NestLoggerWrapper(),
    });
    app = instance;
    await instance.listen(3000);
    logger.info('Application started');

    if (module.hot) {
        module.hot.accept();
        module.hot.dispose(() => instance.close());
    }
}

declare const module: {
    hot?: {
        accept: () => void;
        dispose: (callback: () => Promise<void>) => void;
    };
};

// eslint-disable-next-line unicorn/prefer-top-level-await
bootstrap().catch(async (error: unknown) => {
    logger.error('Failed to start application');
    logger.error(error);
    await flushTraces();
    // the Loki log transport keeps the event loop busy, so the process has to
    // end itself to report the failed start to Docker
    // eslint-disable-next-line unicorn/no-process-exit
    process.exit(1);
});
