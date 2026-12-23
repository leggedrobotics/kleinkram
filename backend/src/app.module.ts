import { RequestContextMiddleware } from '@/routing/middlewares/request-context-middleware.service';
import {
    AuditCredentialSubscriber,
    loadAccessConfig,
} from '@kleinkram/backend-common';
import env from '@kleinkram/backend-common/environment';
import { StorageModule } from '@kleinkram/backend-common/modules/storage/storage.module';
import configuration from '@kleinkram/backend-common/typeorm-config';
import { AccessGroupConfig } from '@kleinkram/shared';
import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { PassportModule } from '@nestjs/passport';
import { ScheduleModule } from '@nestjs/schedule';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PrometheusModule } from '@willsoto/nestjs-prometheus';
import * as pg from 'pg';
import { appVersion } from './app-version';
import { AccessModule } from './endpoints/access/access.module';
import { ActionModule } from './endpoints/action/action.module';
import { ApiKeyModule } from './endpoints/api-key/api-key.module';
import { AuthModule } from './endpoints/auth/auth.module';
import { CategoryModule } from './endpoints/category/category.module';
import { CliModule } from './endpoints/cli/cli.module';
import { FileModule } from './endpoints/file/file.module';
import { HealthModule } from './endpoints/health/health.module';
import { MetricsController } from './endpoints/health/metrics.controller';
import { FoxgloveModule } from './endpoints/integrations/foxglove.module';
import { MetadataModule } from './endpoints/metadata/metadata.module';
import { MissionModule } from './endpoints/mission/mission.module';
import { ProjectModule } from './endpoints/project/project.module';
import { QueueModule } from './endpoints/queue/queue.module';
import { SystemSettingsModule } from './endpoints/system/system-settings.module';
import { TemplatesModule } from './endpoints/templates/templates.module';
import { TopicModule } from './endpoints/topic/topic.module';
import { TriggerModule } from './endpoints/trigger/trigger.module';
import { UserModule } from './endpoints/user/user.module';
import { WorkerModule } from './endpoints/worker/worker.module';
import { APIKeyResolverMiddleware } from './routing/middlewares/api-key-resolver-middleware.service';
import { AuditLoggerMiddleware } from './routing/middlewares/audit-logger-middleware.service';
import { CrossOriginProtectionMiddleware } from './routing/middlewares/cross-origin-protection-middleware.service';
import { NulCharacterMiddleware } from './routing/middlewares/nul-character-middleware.service';
import { RequestOriginMiddleware } from './routing/middlewares/request-origin-middleware.service';
import { VersionCheckerMiddlewareService } from './routing/middlewares/version-checker-middleware.service';

@Module({
    imports: [
        PrometheusModule.register({
            controller: MetricsController,
            defaultLabels: {
                app: 'backend',
                version: appVersion,
            },
        }),

        ConfigModule.forRoot({
            envFilePath: ['.env', '../.env'],
            isGlobal: true,
            load: [
                configuration,
                (): {
                    accessConfig: AccessGroupConfig;
                } => ({ accessConfig: loadAccessConfig() }),
            ],
        }),
        TypeOrmModule.forRootAsync({
            imports: [ConfigModule],
            useFactory: (configService: ConfigService) => ({
                type: 'postgres',
                // TypeORM v1 loads its driver package through a dynamic
                // `require()` that webpack cannot resolve when the app is
                // bundled, so hand it the already bundled `pg` module.
                driver: pg,
                host: configService.getOrThrow<string>('database.host'),
                port: configService.getOrThrow<number>('database.port'),
                username: configService.getOrThrow<string>('database.username'),
                password: configService.getOrThrow<string>('database.password'),
                database: configService.getOrThrow<string>('database.database'),
                poolSize: env.DB_POOL_SIZE ?? 20,
                entities: configService.getOrThrow('entities'),
                synchronize: env.DEV,
                subscribers: [AuditCredentialSubscriber],
                logging: ['warn', 'error'],
            }),
            inject: [ConfigService],
        }),
        FileModule,
        HealthModule,
        FoxgloveModule,
        ProjectModule,
        TopicModule,
        MissionModule,
        QueueModule,
        TriggerModule,
        UserModule,
        AuthModule,
        AccessModule,
        PassportModule,
        ActionModule,
        TemplatesModule,
        MetadataModule,
        WorkerModule,
        SystemSettingsModule,
        CategoryModule,
        CliModule,
        ApiKeyModule,
        ScheduleModule.forRoot(),
        StorageModule,
    ],
})
export class AppModule implements NestModule {
    /**
     * Apply middleware to all routes.
     * Middleware is a function which is called before the route handler.
     *
     * The middleware function has access to the request and response objects
     * and is used find the user by the API key or JWT token.
     *
     * @param consumer
     */
    configure(consumer: MiddlewareConsumer): void {
        consumer
            .apply(
                RequestContextMiddleware,
                RequestOriginMiddleware,
                APIKeyResolverMiddleware,
                AuditLoggerMiddleware,
                NulCharacterMiddleware,
            )
            .forRoutes('*');

        consumer
            .apply(CrossOriginProtectionMiddleware)
            // webhooks are authenticated by the secret in their URL, not by
            // cookies, and may be called from any page
            .exclude('/hooks/{*path}')
            .forRoutes('*');

        consumer
            .apply(VersionCheckerMiddlewareService)
            .exclude(
                '/auth/{*path}', // excludes auth endpoints
                '/integrations/{*path}', // excludes integration endpoints
                '/hooks/{*path}', // excludes hook endpoints
                '/download/{*path}', // download links are opened by any client
                '/api/health', // excludes health check
                '/metrics', // Prometheus scrapes without a client version
                '/cli/config', // lets any CLI version discover the instance
                '/', // excludes root for convenience
                '/favicon.ico', // excludes favicon for browser requests
            )
            .forRoutes('*');
    }
}
