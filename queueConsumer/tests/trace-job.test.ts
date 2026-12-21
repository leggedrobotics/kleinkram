import { TRACE_CONTEXT_OPTION } from '@kleinkram/backend-common/tracing/bullmq-trace-context';
import {
    propagation,
    SpanKind,
    SpanStatusCode,
    trace,
} from '@opentelemetry/api';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import {
    InMemorySpanExporter,
    SimpleSpanProcessor,
    TracerProvider,
} from '@opentelemetry/sdk-trace';
import { Job } from 'bullmq';
import { TraceJob } from '../src/tracing';

const exporter = new InMemorySpanExporter();
trace.setGlobalTracerProvider(
    new TracerProvider({
        spanProcessors: [new SimpleSpanProcessor({ exporter })],
    }),
);
propagation.setGlobalPropagator(new W3CTraceContextPropagator());

const PRODUCER_TRACE_ID = '0af7651916cd43dd8448eb211c80319c';
const PRODUCER_SPAN_ID = 'b7ad6b7169203331';

class Processor {
    calls: Job[] = [];

    @TraceJob()
    process(job: Job): Promise<string> {
        this.calls.push(job);
        return Promise.resolve('done');
    }

    @TraceJob()
    fail(_job: Job): Promise<void> {
        return Promise.reject(new Error('broken file'));
    }
}

const job = (name: string, options?: object, attemptsMade = 1): Job =>
    ({
        id: '7',
        name,
        attemptsMade,
        opts: options,
        queueName: 'files',
    }) as unknown as Job;

const queuedInRequest = {
    attempts: 3,
    [TRACE_CONTEXT_OPTION]: {
        traceparent: `00-${PRODUCER_TRACE_ID}-${PRODUCER_SPAN_ID}-01`,
    },
};

describe('TraceJob', () => {
    afterEach(() => {
        exporter.reset();
    });

    test('should run the handler in a span named after queue and job', async () => {
        const processor = new Processor();

        const result = await processor.process(job('processS3File'));

        expect(result).toBe('done');
        expect(processor.calls).toHaveLength(1);
        const [span] = exporter.getFinishedSpans();
        expect(span.name).toBe('process files processS3File');
        expect(span.kind).toBe(SpanKind.CONSUMER);
        expect(span.parentSpanContext).toBeUndefined();
        expect(span.attributes).toMatchObject({
            /* eslint-disable @typescript-eslint/naming-convention -- OpenTelemetry attribute names */
            'messaging.system': 'bullmq',
            'messaging.destination.name': 'files',
            'messaging.message.id': '7',
            'bullmq.job.attempts_made': 1,
            /* eslint-enable @typescript-eslint/naming-convention */
        });
    });

    test('should start a new trace that links to the span that queued the job', async () => {
        await new Processor().process(job('processS3File', queuedInRequest));

        const [span] = exporter.getFinishedSpans();
        expect(span.parentSpanContext).toBeUndefined();
        expect(span.spanContext().traceId).not.toBe(PRODUCER_TRACE_ID);
        expect(span.links.map((link) => link.context)).toMatchObject([
            { traceId: PRODUCER_TRACE_ID, spanId: PRODUCER_SPAN_ID },
        ]);
    });

    test('should link every attempt of a job to the same producer', async () => {
        const processor = new Processor();

        await processor.process(job('processS3File', queuedInRequest, 0));
        await processor.process(job('processS3File', queuedInRequest, 1));

        const spans = exporter.getFinishedSpans();
        expect(new Set(spans.map((s) => s.spanContext().traceId)).size).toBe(2);
        expect(spans.map((s) => s.links[0]?.context.spanId)).toEqual([
            PRODUCER_SPAN_ID,
            PRODUCER_SPAN_ID,
        ]);
    });

    test('if the job carries no trace context, should run it without a link', async () => {
        const result = await new Processor().process(
            job('processS3File', { attempts: 1 }),
        );

        expect(result).toBe('done');
        const [span] = exporter.getFinishedSpans();
        expect(span.links).toEqual([]);
    });

    test('should record a failure and rethrow it', async () => {
        await expect(new Processor().fail(job('x'))).rejects.toThrow(
            'broken file',
        );

        const [span] = exporter.getFinishedSpans();
        expect(span.status.code).toBe(SpanStatusCode.ERROR);
        expect(span.events.map((event) => event.name)).toContain('exception');
    });
});
