import { SpanStatusCode, trace } from '@opentelemetry/api';
import {
    InMemorySpanExporter,
    SimpleSpanProcessor,
    TracerProvider,
} from '@opentelemetry/sdk-trace';
import { traceWrapper } from '../src/tracing';

const exporter = new InMemorySpanExporter();
trace.setGlobalTracerProvider(
    new TracerProvider({
        spanProcessors: [new SimpleSpanProcessor({ exporter })],
    }),
);

/** The wrapper ends the span of a promise only after the promise settled. */
const flushPromises = (): Promise<void> =>
    new Promise((resolve) => setImmediate(resolve));

describe('traceWrapper', () => {
    afterEach(() => {
        exporter.reset();
    });

    test('should leave the status of a successful call unset', async () => {
        const result = traceWrapper(() => 42, 'sync-ok')();
        await traceWrapper(() => Promise.resolve('done'), 'async-ok')();
        await flushPromises();

        expect(result).toBe(42);
        const spans = exporter.getFinishedSpans();
        expect(spans.map((span) => span.name)).toEqual(['sync-ok', 'async-ok']);
        for (const span of spans) {
            expect(span.status.code).toBe(SpanStatusCode.UNSET);
            expect(span.events).toHaveLength(0);
        }
    });

    test('if the function throws, should mark the span as an error and rethrow', () => {
        const failing = traceWrapper((): number => {
            throw new Error('sync failure');
        }, 'sync-fail');

        expect(() => failing()).toThrow('sync failure');

        const [span] = exporter.getFinishedSpans();
        expect(span.status).toEqual({
            code: SpanStatusCode.ERROR,
            message: 'sync failure',
        });
        expect(span.events.map((event) => event.name)).toEqual(['exception']);
        expect(span.attributes).not.toHaveProperty('error');
    });

    test('if the promise rejects, should mark the span as an error and pass the rejection on', async () => {
        const failing = traceWrapper(
            () => Promise.reject(new Error('async failure')),
            'async-fail',
        );

        await expect(failing()).rejects.toThrow('async failure');
        await flushPromises();

        const [span] = exporter.getFinishedSpans();
        expect(span.status).toEqual({
            code: SpanStatusCode.ERROR,
            message: 'async failure',
        });
        expect(span.events.map((event) => event.name)).toEqual(['exception']);
    });

    test('if something other than an Error is thrown, should set the status without a message', () => {
        expect(() =>
            traceWrapper(() => {
                // eslint-disable-next-line @typescript-eslint/only-throw-error
                throw 'plain string';
            }, 'string-fail')(),
        ).toThrow();

        const [span] = exporter.getFinishedSpans();
        expect(span.status).toEqual({ code: SpanStatusCode.ERROR });
    });
});
