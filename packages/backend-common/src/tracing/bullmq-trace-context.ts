/**
 * Carries the trace context from the code that queues a BullMQ job to the
 * worker that processes it, following the OpenTelemetry messaging semantic
 * conventions: queuing a job is a PRODUCER span `send <queue>`, and the job's
 * own CONSUMER span links to it.
 *
 * The context travels in the job options under `traceContext` rather than in
 * the job data, so it reaches the worker without passing through the job's
 * payload types. BullMQ stores the options with the job, so every retry of the
 * job sees the same context.
 *
 * This file imports nothing but the OpenTelemetry API, so the
 * `instrumentation.ts` files can load it before the application.
 */
import {
    context,
    isSpanContextValid,
    type Link,
    propagation,
    ROOT_CONTEXT,
    type Span,
    SpanKind,
    SpanStatusCode,
    trace,
} from '@opentelemetry/api';

export const TRACE_CONTEXT_OPTION = 'traceContext';

type JobOptions = Record<string, unknown> | undefined;

interface QueuedJob {
    id?: unknown;
}

interface ProducerQueue {
    name: string;
}

interface BulkJob {
    name: string;
    data: unknown;
    opts?: JobOptions;
}

export type Add = (
    this: ProducerQueue,
    name: string,
    data: unknown,
    options?: JobOptions,
) => Promise<unknown>;
export type AddBulk = (
    this: ProducerQueue,
    jobs: BulkJob[],
    ...rest: unknown[]
) => Promise<unknown>;

const tracer = trace.getTracer('bullmq-producer');

/**
 * Runs `send` in a PRODUCER span and hands it the job options with the span's
 * context injected. Without an active span (a job queued at startup or by a
 * timer) there is nothing to link to, and a span of its own would only start
 * a trace of one span, so the job is queued as it is.
 */
const sendInProducerSpan = <T>(
    queue: string,
    attributes: Record<string, string | number>,
    send: (inject: (options: JobOptions) => JobOptions) => Promise<T>,
    messageId?: (result: T) => unknown,
): Promise<T> => {
    if (trace.getSpan(context.active()) === undefined) {
        return send((options) => options);
    }
    return tracer.startActiveSpan(
        `send ${queue}`,
        {
            kind: SpanKind.PRODUCER,
            /* eslint-disable @typescript-eslint/naming-convention -- OpenTelemetry attribute names */
            attributes: {
                'messaging.system': 'bullmq',
                'messaging.operation.type': 'send',
                'messaging.destination.name': queue,
                ...attributes,
            },
            /* eslint-enable @typescript-eslint/naming-convention */
        },
        async (span: Span) => {
            const carrier: Record<string, string> = {};
            propagation.inject(context.active(), carrier);
            try {
                const result = await send((options) => ({
                    ...options,
                    [TRACE_CONTEXT_OPTION]: carrier,
                }));
                const id = messageId?.(result);
                if (typeof id === 'string' || typeof id === 'number') {
                    span.setAttribute('messaging.message.id', String(id));
                }
                return result;
            } catch (error) {
                span.recordException(error as Error);
                span.setStatus({ code: SpanStatusCode.ERROR });
                throw error;
            } finally {
                span.end();
            }
        },
    );
};

/**
 * Wraps `Queue.prototype.add` of BullMQ. Repeatable jobs are queued unchanged:
 * BullMQ creates each repetition later from the stored options, long after the
 * request that scheduled them.
 */
export const wrapAdd = (original: Add): Add =>
    function (
        this: ProducerQueue,
        name: string,
        data: unknown,
        options?: JobOptions,
    ) {
        if (options?.repeat !== undefined) {
            return Reflect.apply(original, this, [name, data, options]);
        }
        return sendInProducerSpan(
            this.name,
            // eslint-disable-next-line @typescript-eslint/naming-convention -- OpenTelemetry attribute name
            { 'bullmq.job.name': name },
            (inject) =>
                Reflect.apply(original, this, [name, data, inject(options)]),
            (job) => (job as QueuedJob | undefined)?.id,
        );
    };

/** Wraps `Queue.prototype.addBulk` of BullMQ: one span for the whole batch. */
export const wrapAddBulk = (original: AddBulk): AddBulk =>
    function (this: ProducerQueue, jobs: BulkJob[], ...rest: unknown[]) {
        return sendInProducerSpan(
            this.name,
            // eslint-disable-next-line @typescript-eslint/naming-convention -- OpenTelemetry attribute name
            { 'messaging.batch.message_count': jobs.length },
            (inject) =>
                Reflect.apply(original, this, [
                    jobs.map((job) => ({ ...job, opts: inject(job.opts) })),
                    ...rest,
                ]),
        );
    };

const isCarrier = (value: unknown): value is Record<string, string> =>
    typeof value === 'object' &&
    value !== null &&
    Object.values(value).every((entry) => typeof entry === 'string');

/**
 * The link from a job's span to the span that queued it. Jobs queued without
 * a trace context, e.g. by a timer or before the producer was instrumented,
 * get none.
 */
export const producerLinks = (options: unknown): Link[] => {
    const carrier: unknown =
        typeof options === 'object' && options !== null
            ? (options as Record<string, unknown>)[TRACE_CONTEXT_OPTION]
            : undefined;
    if (!isCarrier(carrier)) return [];
    const spanContext = trace.getSpanContext(
        propagation.extract(ROOT_CONTEXT, carrier),
    );
    return spanContext !== undefined && isSpanContextValid(spanContext)
        ? [{ context: spanContext }]
        : [];
};
