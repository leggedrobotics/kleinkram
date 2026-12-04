import { SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import {
    InMemorySpanExporter,
    SimpleSpanProcessor,
    TracerProvider,
} from '@opentelemetry/sdk-trace';
import { Job } from 'bull';
import 'reflect-metadata';
import { TraceJob } from '../src/tracing';

const exporter = new InMemorySpanExporter();
trace.setGlobalTracerProvider(
    new TracerProvider({
        spanProcessors: [new SimpleSpanProcessor({ exporter })],
    }),
);

/** Stands in for `@Process`, which stores its options the same way. */
const PROCESS_METADATA = 'bull_module_queue_process';
const markAsProcess =
    (options: object): MethodDecorator =>
    (_target, _propertyKey, descriptor) => {
        Reflect.defineMetadata(
            PROCESS_METADATA,
            options,
            descriptor.value as object,
        );
    };

class Processor {
    calls: Job[] = [];

    @markAsProcess({ name: 'decorator-above' })
    @TraceJob()
    process(job: Job): Promise<string> {
        this.calls.push(job);
        return Promise.resolve('done');
    }

    @TraceJob()
    @markAsProcess({ name: 'decorator-below' })
    fail(_job: Job): Promise<void> {
        return Promise.reject(new Error('broken file'));
    }
}

const job = (name: string): Job =>
    ({
        id: 7,
        name,
        attemptsMade: 1,
        queue: { name: 'file-queue' },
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
        expect(span.name).toBe('process file-queue processS3File');
        expect(span.kind).toBe(SpanKind.CONSUMER);
        expect(span.parentSpanContext).toBeUndefined();
        expect(span.attributes).toMatchObject({
            /* eslint-disable @typescript-eslint/naming-convention -- OpenTelemetry attribute names */
            'messaging.destination.name': 'file-queue',
            'messaging.message.id': '7',
            'bull.job.attempts_made': 1,
            /* eslint-enable @typescript-eslint/naming-convention */
        });
    });

    test('should leave the job name out for unnamed jobs', async () => {
        await new Processor().process(job('__default__'));

        expect(exporter.getFinishedSpans().map((s) => s.name)).toEqual([
            'process file-queue',
        ]);
    });

    test('should record a failure and rethrow it', async () => {
        await expect(new Processor().fail(job('x'))).rejects.toThrow(
            'broken file',
        );

        const [span] = exporter.getFinishedSpans();
        expect(span.status.code).toBe(SpanStatusCode.ERROR);
        expect(span.events.map((event) => event.name)).toContain('exception');
    });

    test('should keep the metadata of @Process in either decorator order', () => {
        const { process, fail } = Object.getOwnPropertyDescriptors(
            Processor.prototype,
        );

        expect(
            Reflect.getMetadata(PROCESS_METADATA, process.value as object),
        ).toEqual({ name: 'decorator-above' });
        expect(
            Reflect.getMetadata(PROCESS_METADATA, fail.value as object),
        ).toEqual({
            name: 'decorator-below',
        });
    });
});
