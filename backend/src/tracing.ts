import { PrometheusExporter } from '@opentelemetry/exporter-prometheus';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { ExpressInstrumentation } from '@opentelemetry/instrumentation-express';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { NestInstrumentation } from '@opentelemetry/instrumentation-nestjs-core';
import { PgInstrumentation } from '@opentelemetry/instrumentation-pg';
import { UndiciInstrumentation } from '@opentelemetry/instrumentation-undici';
import { WinstonInstrumentation } from '@opentelemetry/instrumentation-winston';
import { NodeSDK } from '@opentelemetry/sdk-node';
import {
    BatchSpanProcessor,
    ParentBasedSampler,
    TraceIdRatioBasedSampler,
} from '@opentelemetry/sdk-trace';
import type { IncomingMessage } from 'node:http';
import logger from './logger';

/** Polled every few seconds; tracing them only adds noise. */
const UNTRACED_PATHS = new Set(['/metrics', '/api/health']);

/**
 * The production bundle contains express and Nest, so their instrumentations
 * can't patch them and nothing sets `http.route`. Name the HTTP server span
 * after the route express matched (e.g. `GET /files/:uuid`) instead.
 */
const httpInstrumentation = new HttpInstrumentation({
    ignoreIncomingRequestHook: (request) =>
        UNTRACED_PATHS.has((request.url ?? '').split('?')[0] ?? ''),
    applyCustomAttributesOnSpan: (span, request) => {
        const { route, baseUrl, method } = request as IncomingMessage & {
            route?: { path?: unknown };
            baseUrl?: string;
        };
        if (typeof route?.path !== 'string') return;
        const path = `${baseUrl ?? ''}${route.path}`;
        span.setAttribute('http.route', path);
        span.updateName(`${method ?? 'GET'} ${path}`);
    },
});

const exporter = new OTLPTraceExporter({
    url: 'http://tempo:4318/v1/traces',
    concurrencyLimit: 10, // an optional limit on pending requests
    timeoutMillis: 10_000,
});

const sdk = new NodeSDK({
    traceExporter: exporter,
    spanProcessors: [
        new BatchSpanProcessor({
            exporter,
            exportTimeoutMillis: 20_000,
            maxQueueSize: 512,
            scheduledDelayMillis: 5000,
            maxExportBatchSize: 512,
        }),
    ],

    metricReaders: [
        new PrometheusExporter({
            prefix: 'backend_trace_',
        }),
    ],
    serviceName: 'backend',
    sampler: new ParentBasedSampler({
        // here you can adjust the sampling rate (currently 100%)
        root: new TraceIdRatioBasedSampler(1),
    }),
    autoDetectResources: true,
    instrumentations: [
        new NestInstrumentation(),
        new ExpressInstrumentation(),
        httpInstrumentation,
        new UndiciInstrumentation(),
        new WinstonInstrumentation(),
        new PgInstrumentation(),
    ],
});

// gracefully shut down the SDK on process exit
process.on('SIGTERM', () => {
    sdk.shutdown()
        .then(() => logger.debug('Tracing terminated'))
        .catch((error: unknown) =>
            logger.error('Error terminating tracing', error),
        )
        .finally(() => process.exit(0));
});

// eslint-disable-next-line @typescript-eslint/naming-convention -- webpack's name
declare const __non_webpack_require__: NodeJS.Require | undefined;

/**
 * Starts the SDK. Webpack caches `http`/`https` the first time the bundle
 * loads them, which happens before this runs, so the require hook of the HTTP
 * instrumentation never fires and incoming requests get no span. Requiring
 * them again through Node's own `require` triggers the hook, which patches the
 * shared module objects in place.
 */
export function startTracing(): void {
    sdk.start();

    const nodeRequire =
        typeof __non_webpack_require__ === 'function'
            ? __non_webpack_require__
            : require;
    nodeRequire('node:http');
    nodeRequire('node:https');
}

export default sdk;
