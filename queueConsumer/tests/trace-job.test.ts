import { SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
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

const job = (name: string): Job =>
    ({
        id: '7',
        name,
        attemptsMade: 1,
        queueName: 'files',
    }) as unknown as Job;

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

    test('should record a failure and rethrow it', async () => {
        await expect(new Processor().fail(job('x'))).rejects.toThrow(
            'broken file',
        );

        const [span] = exporter.getFinishedSpans();
        expect(span.status.code).toBe(SpanStatusCode.ERROR);
        expect(span.events.map((event) => event.name)).toContain('exception');
    });
});
