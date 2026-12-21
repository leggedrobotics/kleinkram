/**
 * OpenTelemetry setup, loaded with `node --require ./dist/instrumentation.js`
 * before the application. The instrumentations patch packages when they are
 * first required, so the SDK has to run before anything else loads them. For
 * the same reason this file must not import application code (the logger
 * would load winston before it is patched); the helpers from
 * `backend-common/tracing` import nothing from Kleinkram. Webpack bundles the
 * version from `package.json`, so the image does not need to ship that file.
 *
 * Sampling, the exporter endpoint and the resource attributes follow the
 * standard `OTEL_*` environment variables, see `docs/development/environment-variables.md`.
 */
import { BullMqProducerInstrumentation } from '@kleinkram/backend-common/tracing/bullmq-instrumentation';
import { maskDownloadToken } from '@kleinkram/backend-common/tracing/download-token';
import { serializeRedisCommand } from '@kleinkram/backend-common/tracing/redis-statement';
import { serviceResource } from '@kleinkram/backend-common/tracing/service-resource';
import { PrometheusExporter } from '@opentelemetry/exporter-prometheus';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { AwsInstrumentation } from '@opentelemetry/instrumentation-aws-sdk';
import {
    ExpressInstrumentation,
    ExpressLayerType,
} from '@opentelemetry/instrumentation-express';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { IORedisInstrumentation } from '@opentelemetry/instrumentation-ioredis';
import { NestInstrumentation } from '@opentelemetry/instrumentation-nestjs-core';
import { PgInstrumentation } from '@opentelemetry/instrumentation-pg';
import { UndiciInstrumentation } from '@opentelemetry/instrumentation-undici';
import { WinstonInstrumentation } from '@opentelemetry/instrumentation-winston';
import { NodeSDK } from '@opentelemetry/sdk-node';
import {
    BatchSpanProcessor,
    type Span,
    type SpanProcessor,
} from '@opentelemetry/sdk-trace';
import type { IncomingMessage } from 'node:http';
import { version } from '../package.json';

/** Polled every few seconds; tracing them only adds noise. */
const UNTRACED_PATHS = new Set(['/metrics', '/api/health']);

/** Used when neither OTLP endpoint variable is set. */
const DEFAULT_TRACES_ENDPOINT = 'http://tempo:4318/v1/traces';

// When a variable is set, the exporter reads it itself.
const tracesEndpoint =
    (process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT ??
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT)
        ? undefined
        : DEFAULT_TRACES_ENDPOINT;

/**
 * Names the HTTP server span after the route express matched (e.g.
 * `GET /files/:uuid`) instead of only the method, so traces can be searched
 * by endpoint.
 */
const httpInstrumentation = new HttpInstrumentation({
    ignoreIncomingRequestHook: (request) =>
        UNTRACED_PATHS.has((request.url ?? '').split('?')[0] ?? ''),
    // Without a parent, outgoing requests are background work such as the
    // log shipping to Loki, and every one would become its own trace.
    requireParentforOutgoingSpans: true,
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

const URL_ATTRIBUTES = ['url.path', 'url.full', 'http.target', 'http.url'];

/**
 * Masks the signed token of download links in the URL attributes the HTTP and
 * Nest instrumentations set when they start a span.
 */
const downloadTokenMasker: SpanProcessor = {
    onStart: (span: Span) => {
        for (const key of URL_ATTRIBUTES) {
            const value = span.attributes[key];
            if (typeof value === 'string') {
                span.setAttribute(key, maskDownloadToken(value));
            }
        }
    },
    onEnd: () => {
        // the attributes are masked when the span starts
    },
    forceFlush: () => Promise.resolve(),
    shutdown: () => Promise.resolve(),
};

const exporter = new OTLPTraceExporter({
    url: tracesEndpoint,
    concurrencyLimit: 10,
    timeoutMillis: 10_000,
});

const sdk = new NodeSDK({
    spanProcessors: [
        downloadTokenMasker,
        new BatchSpanProcessor({
            exporter,
            exportTimeoutMillis: 20_000,
            maxQueueSize: 2048,
            scheduledDelayMillis: 5000,
            maxExportBatchSize: 512,
        }),
    ],
    // Logs go to Loki through winston; without this the SDK would also
    // export them over OTLP.
    logRecordProcessors: [],
    metricReaders: [
        new PrometheusExporter({
            prefix: 'backend_trace_',
        }),
    ],
    resource: serviceResource('backend', version),
    autoDetectResources: true,
    instrumentations: [
        new NestInstrumentation(),
        new ExpressInstrumentation({
            ignoreLayersType: [ExpressLayerType.MIDDLEWARE],
        }),
        httpInstrumentation,
        new UndiciInstrumentation({ requireParentforSpans: true }),
        new WinstonInstrumentation({ disableLogSending: true }),
        // Parameter values stay out of the spans: `enhancedDatabaseReporting`
        // is off, and TypeORM sends them separately from the statement.
        new PgInstrumentation({
            requireParentSpan: true,
            ignoreConnectSpans: true,
        }),
        // BullMQ polls Redis all the time; `requireParentSpan` (the default)
        // keeps those commands out unless a request or job issued them.
        new IORedisInstrumentation({
            requireParentSpan: true,
            dbStatementSerializer: serializeRedisCommand,
        }),
        new AwsInstrumentation({ suppressInternalInstrumentation: true }),
        // Links the trace of every job to the request or job that queued it.
        new BullMqProducerInstrumentation(),
    ],
});

sdk.start();

process.once('SIGTERM', () => {
    sdk.shutdown()
        .catch((error: unknown) => {
            console.error('Error terminating tracing', error);
        })
        .finally(() => process.exit(0));
});
