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
 * standard `OTEL_*` environment variables, see `docs/development/environment-variables.md`. `main.ts`
 * flushes the spans on SIGTERM through `flushTraces` in `tracing.ts`.
 */
import { BullMqProducerInstrumentation } from '@kleinkram/backend-common/tracing/bullmq-instrumentation';
import { serializeRedisCommand } from '@kleinkram/backend-common/tracing/redis-statement';
import { serviceResource } from '@kleinkram/backend-common/tracing/service-resource';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { AwsInstrumentation } from '@opentelemetry/instrumentation-aws-sdk';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { IORedisInstrumentation } from '@opentelemetry/instrumentation-ioredis';
import { PgInstrumentation } from '@opentelemetry/instrumentation-pg';
import { UndiciInstrumentation } from '@opentelemetry/instrumentation-undici';
import { WinstonInstrumentation } from '@opentelemetry/instrumentation-winston';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { BatchSpanProcessor } from '@opentelemetry/sdk-trace';
import { version } from '../package.json';

/** Used when neither OTLP endpoint variable is set. */
const DEFAULT_TRACES_ENDPOINT = 'http://tempo:4318/v1/traces';

// When a variable is set, the exporter reads it itself.
const tracesEndpoint =
    (process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT ??
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT)
        ? undefined
        : DEFAULT_TRACES_ENDPOINT;

const exporter = new OTLPTraceExporter({
    url: tracesEndpoint,
    concurrencyLimit: 10,
    timeoutMillis: 10_000,
});

const sdk = new NodeSDK({
    spanProcessors: [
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
    resource: serviceResource('queue-consumer', version),
    autoDetectResources: true,
    instrumentations: [
        // The worker serves no API. Outgoing requests (S3, docker, Loki) are
        // only traced inside a job span, see `TraceJob` in `tracing.ts`.
        new HttpInstrumentation({
            ignoreIncomingRequestHook: () => true,
            requireParentforOutgoingSpans: true,
        }),
        new UndiciInstrumentation({ requireParentforSpans: true }),
        new WinstonInstrumentation({ disableLogSending: true }),
        // Parameter values stay out of the spans: `enhancedDatabaseReporting`
        // is off, and TypeORM sends them separately from the statement.
        new PgInstrumentation({
            requireParentSpan: true,
            ignoreConnectSpans: true,
        }),
        // BullMQ polls Redis all the time; `requireParentSpan` (the default)
        // keeps those commands out unless a job issued them.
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
