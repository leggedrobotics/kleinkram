import { runMigrations } from '@kleinkram/backend-common/database-migrations';
import environment from '@kleinkram/backend-common/environment';
import { NestFactory, Reflector } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import { Request } from 'express';
import 'reflect-metadata';
import { migrations } from '../migration';
import { AppModule } from './app.module';
import { AuthFlowExceptionRedirectFilter } from './routing/filters/auth-flow-exception';

import { ErrorResponseDto } from '@kleinkram/api-dto';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import * as fs from 'node:fs';
import { register } from 'prom-client';
import logger, { NestLoggerWrapper } from './logger';
import {
    MIN_CLIENT_VERSION_HEADER,
    SERVER_VERSION_HEADER,
} from './routing/client-version';
import { GlobalErrorFilter } from './routing/filters/global-error-filter';
import { GlobalResponseValidationInterceptor } from './routing/interceptors/output-validation';
import { AddVersionInterceptor } from './routing/interceptors/version-injector';
import { requestTracking } from './routing/middlewares/request-tracking';
import { responseCompression } from './routing/middlewares/response-compression';
import { REQUEST_ID_HEADER } from './routing/request-id';

interface ExpressLayer {
    route?: {
        path: string;
        stack: { method: string }[];
    };
}

interface ExpressRouter {
    stack: ExpressLayer[];
}

interface HttpServerWithRouter {
    _events?: {
        request?: {
            _router?: ExpressRouter;
        };
    };
}

function saveEndpointsAsJson(app: INestApplication, filename: string): void {
    const server = app.getHttpServer() as HttpServerWithRouter;

    const router = server._events?.request?._router;

    if (!router) {
        return;
    }

    const endpoints = router.stack
        .filter((r) => r.route)
        .map((r) => ({
            url: r.route?.path,
            method: r.route?.stack[0]?.method,
        }));

    try {
        fs.writeFileSync(filename, JSON.stringify(endpoints, null, 2));
    } catch (error) {
        logger.warn(
            `Failed to save endpoints to ${filename}: ${String(error)}`,
        );
    }
}

/**
 * Reads the secrets before Nest builds any module, so that a missing or weak
 * one is the first error in the log.
 */
function readSecrets(): void {
    const getters: (() => string)[] = [
        () => environment.JWT_SECRET,
        () => environment.DB_PASSWORD,
        () => environment.S3_SECRET_KEY,
    ];
    for (const read of getters) read();
}

async function bootstrap(): Promise<void> {
    readSecrets();
    await runMigrations(migrations, logger);

    const app = await NestFactory.create<NestExpressApplication>(AppModule, {
        logger: new NestLoggerWrapper(),
    });

    // which reverse proxies may report the client address in
    // X-Forwarded-For; `request.ip` and the throttler rely on it
    app.set('trust proxy', environment.TRUST_PROXY);

    app.use(requestTracking);

    // Registered before the body parser, so that its errors (a body too
    // large, malformed JSON) reach the browser with CORS headers as well.
    // The signed Foxglove file links are fetched by the Foxglove web app, so
    // its preflight requests have to be answered for that route as well.
    const foxgloveOrigins = [
        'https://app.foxglove.dev',
        'https://embed.foxglove.dev',
    ];
    app.enableCors((request: Request, callback) => {
        const isFoxgloveRoute = request.url.startsWith(
            '/integrations/foxglove/',
        );
        callback(null, {
            origin: isFoxgloveRoute
                ? foxgloveOrigins
                : [environment.FRONTEND_URL, environment.DOCS_URL],
            methods: isFoxgloveRoute
                ? 'GET,HEAD'
                : 'GET,HEAD,PUT,PATCH,POST,DELETE',
            exposedHeaders: isFoxgloveRoute
                ? [REQUEST_ID_HEADER]
                : [
                      SERVER_VERSION_HEADER,
                      MIN_CLIENT_VERSION_HEADER,
                      'Date',
                      'Retry-After',
                      REQUEST_ID_HEADER,
                  ],
            preflightContinue: false,
            credentials: !isFoxgloveRoute,
            optionsSuccessStatus: 204,
            // 2 h is the longest preflight cache Chromium honors.
            maxAge: 7200,
        });
    });

    app.useBodyParser('json', { limit: '50mb' });

    /**
     * Compress responses in the application rather than relying on a reverse
     * proxy, so every deployment benefits. Set API_COMPRESSION_ENABLED=false
     * when a proxy in front of the API already compresses.
     */
    if (environment.API_COMPRESSION_ENABLED) {
        app.use(responseCompression());
    } else {
        logger.info(
            'Response compression is disabled (API_COMPRESSION_ENABLED=false)',
        );
    }

    app.useGlobalInterceptors(new AddVersionInterceptor());
    app.use(cookieParser());
    app.useGlobalFilters(new AuthFlowExceptionRedirectFilter());
    app.useGlobalPipes(
        new ValidationPipe({
            whitelist: true,
            forbidNonWhitelisted: true,
            forbidUnknownValues: true,
            transform: true,
            transformOptions: {
                enableImplicitConversion: true,
            },
        }),
    );
    app.useGlobalFilters(new GlobalErrorFilter());

    /**
     * replaces query string parser with qs
     */
    app.set('query parser', 'extended');

    /**
     * Applies the global response validation interceptor to the application.
     * This is only enabled in the development environment.
     */
    if (environment.DEV) {
        logger.debug(
            `Enabling global response validation interceptor (dev-mode = ${environment.DEV.toString()})`,
        );
        logger.warn(
            'Global response validation interceptor is enabled. This should only be ' +
                'enabled in development mode. This may slow down the application.',
        );
        app.useGlobalInterceptors(
            new GlobalResponseValidationInterceptor(new Reflector()),
        );
    }

    const config = new DocumentBuilder()
        .setTitle('API Documentation')
        .setDescription('API description')
        .setVersion('1.0')
        .build();

    logger.debug('Creating Swagger document');
    const document = SwaggerModule.createDocument(app, config, {
        extraModels: [ErrorResponseDto],
    });
    SwaggerModule.setup('swagger', app, document, {
        jsonDocumentUrl: 'swagger/json',
        yamlDocumentUrl: 'swagger/yaml',
        swaggerUiEnabled: environment.DEV,
    });

    await app.listen(3000);
    logger.debug('Listening on port 3000');

    logger.debug('Save endpoints as JSON');
    saveEndpointsAsJson(app, '.endpoints/__generated__endpoints.json');
    logger.debug('Endpoints saved');

    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
    if (module.hot) {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access
        module.hot.accept();

        // eslint-disable-next-line @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access
        module.hot.dispose(() => {
            // eslint-disable-next-line @typescript-eslint/no-floating-promises
            app.close();
            register.clear();
        });
    }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
declare const module: any;

// eslint-disable-next-line unicorn/prefer-top-level-await
bootstrap().catch((error: unknown) => {
    logger.error('Failed to start application');

    // print stack trace
    if (error instanceof Error) {
        logger.error(error.stack);
    } else {
        logger.error(error);
    }

    // the Redis and database clients keep the event loop busy, so the process
    // has to end itself to report the failed start to Docker
    // eslint-disable-next-line unicorn/no-process-exit
    process.exit(1);
});
