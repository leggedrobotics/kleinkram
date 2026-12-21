import {
    producerLinks,
    TRACE_CONTEXT_OPTION,
    wrapAdd,
    wrapAddBulk,
} from '@kleinkram/backend-common/tracing/bullmq-trace-context';
import {
    context,
    propagation,
    SpanKind,
    SpanStatusCode,
    trace,
    TraceFlags,
} from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import {
    InMemorySpanExporter,
    SimpleSpanProcessor,
    TracerProvider,
} from '@opentelemetry/sdk-trace';

const exporter = new InMemorySpanExporter();
trace.setGlobalTracerProvider(
    new TracerProvider({
        spanProcessors: [new SimpleSpanProcessor({ exporter })],
    }),
);
context.setGlobalContextManager(new AsyncLocalStorageContextManager());
propagation.setGlobalPropagator(new W3CTraceContextPropagator());

const tracer = trace.getTracer('test');

type Call = unknown[];

/** Stands in for a BullMQ queue; `add` resolves to a job with an id. */
const fakeQueue = (
    fail = false,
): {
    name: string;
    calls: Call[];
    add: (
        name: string,
        data: unknown,
        options?: Record<string, unknown>,
    ) => Promise<unknown>;
    addBulk: (
        jobs: { name: string; data: unknown; opts?: Record<string, unknown> }[],
    ) => Promise<unknown>;
} => {
    const calls: Call[] = [];
    return {
        name: 'files',
        calls,
        add: wrapAdd(function (name, data, options) {
            calls.push([name, data, options]);
            return fail
                ? Promise.reject(new Error('redis down'))
                : Promise.resolve({ id: 42 });
        }),
        addBulk: wrapAddBulk(function (jobs) {
            calls.push([jobs]);
            return Promise.resolve(jobs);
        }),
    };
};

const inRequest = <T>(queue: () => Promise<T>): Promise<T> =>
    tracer.startActiveSpan('GET /files', async (span) => {
        try {
            return await queue();
        } finally {
            span.end();
        }
    });

const carrierOf = (options: unknown): Record<string, string> =>
    (options as Record<string, Record<string, string>>)[TRACE_CONTEXT_OPTION];

describe('BullMQ Producer Tracing', () => {
    afterEach(() => {
        exporter.reset();
    });

    test('should queue a named job in a producer span and store its context in the options', async () => {
        const queue = fakeQueue();

        await inRequest(() =>
            queue.add('processS3File', { uuid: 'a' }, { attempts: 3 }),
        );

        const producer = exporter
            .getFinishedSpans()
            .find((span) => span.kind === SpanKind.PRODUCER);
        const request = exporter
            .getFinishedSpans()
            .find((span) => span.name === 'GET /files');
        expect(producer?.name).toBe('send files');
        expect(producer?.parentSpanContext?.spanId).toBe(
            request?.spanContext().spanId,
        );
        expect(producer?.attributes).toMatchObject({
            /* eslint-disable @typescript-eslint/naming-convention -- OpenTelemetry attribute names */
            'messaging.system': 'bullmq',
            'messaging.operation.type': 'send',
            'messaging.destination.name': 'files',
            'messaging.message.id': '42',
            'bullmq.job.name': 'processS3File',
            /* eslint-enable @typescript-eslint/naming-convention */
        });

        const [name, data, options] = queue.calls[0] ?? [];
        expect(name).toBe('processS3File');
        expect(data).toEqual({ uuid: 'a' });
        expect(options).toMatchObject({ attempts: 3 });
        const { spanId, traceId } = producer?.spanContext() ?? {};
        expect(carrierOf(options).traceparent).toBe(
            `00-${traceId ?? ''}-${spanId ?? ''}-01`,
        );
    });

    test('if no span is active, should queue the job unchanged without a span', async () => {
        const queue = fakeQueue();

        await queue.add('processS3File', { uuid: 'a' });

        expect(queue.calls[0]).toEqual([
            'processS3File',
            { uuid: 'a' },
            undefined,
        ]);
        expect(exporter.getFinishedSpans()).toHaveLength(0);
    });

    test('if the job repeats, should queue it unchanged', async () => {
        const queue = fakeQueue();
        const options = { repeat: { cron: '0 * * * *' } };

        await inRequest(() => queue.add('cleanup', {}, options));

        expect(queue.calls[0]).toEqual(['cleanup', {}, options]);
        expect(
            exporter
                .getFinishedSpans()
                .filter((span) => span.kind === SpanKind.PRODUCER),
        ).toHaveLength(0);
    });

    test('if queuing fails, should mark the producer span as failed and rethrow', async () => {
        await expect(
            inRequest(() => fakeQueue(true).add('x', {})),
        ).rejects.toThrow('redis down');

        const producer = exporter
            .getFinishedSpans()
            .find((span) => span.kind === SpanKind.PRODUCER);
        expect(producer?.status.code).toBe(SpanStatusCode.ERROR);
    });

    test('should store the context of one producer span in every job of a bulk add', async () => {
        const queue = fakeQueue();

        await inRequest(() =>
            queue.addBulk([
                { name: 'a', data: 1 },
                { name: 'b', data: 2, opts: { delay: 5 } },
            ]),
        );

        const producers = exporter
            .getFinishedSpans()
            .filter((span) => span.kind === SpanKind.PRODUCER);
        expect(producers).toHaveLength(1);
        expect(producers[0]?.attributes['messaging.batch.message_count']).toBe(
            2,
        );
        const [jobs] = queue.calls[0] as [{ opts: object }[]];
        expect(jobs[1]?.opts).toMatchObject({ delay: 5 });
        expect(carrierOf(jobs[0]?.opts).traceparent).toBe(
            carrierOf(jobs[1]?.opts).traceparent,
        );
    });

    test('should turn the stored context into a link to the producer span', () => {
        const traceId = '0af7651916cd43dd8448eb211c80319c';
        const spanId = 'b7ad6b7169203331';

        const links = producerLinks({
            attempts: 3,
            [TRACE_CONTEXT_OPTION]: {
                traceparent: `00-${traceId}-${spanId}-01`,
            },
        });

        expect(links).toHaveLength(1);
        expect(links[0]?.context).toMatchObject({
            traceId,
            spanId,
            traceFlags: TraceFlags.SAMPLED,
            isRemote: true,
        });
    });

    test.each([
        ['no options', undefined],
        ['options without a context', { attempts: 3 }],
        ['a context that is not an object', { [TRACE_CONTEXT_OPTION]: 'x' }],
        [
            'an invalid traceparent',
            { [TRACE_CONTEXT_OPTION]: { traceparent: 'garbage' } },
        ],
    ])('if the job has %s, should return no link', (_case, options) => {
        expect(producerLinks(options)).toEqual([]);
    });
});
