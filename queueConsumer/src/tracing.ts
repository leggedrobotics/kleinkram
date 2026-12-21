import {
    Exception,
    ROOT_CONTEXT,
    SpanKind,
    SpanStatusCode,
    trace,
    type Span,
} from '@opentelemetry/api';
import type { Job } from 'bull';

/**
 * Exports the spans that are still buffered. `main.ts` calls it on SIGTERM,
 * after the worker has revoked the API keys of its running actions. The SDK
 * lives in the separate `instrumentation.js` bundle, so it is reached through
 * the global tracer provider.
 */
export const flushTraces = async (): Promise<void> => {
    const globalProvider: object = trace.getTracerProvider();
    const provider: object =
        'getDelegate' in globalProvider
            ? (globalProvider as { getDelegate: () => object }).getDelegate()
            : globalProvider;
    if (!('forceFlush' in provider)) return;
    try {
        await (provider as { forceFlush: () => Promise<void> }).forceFlush();
    } catch {
        // Losing the last spans must not keep the worker from exiting.
    }
};

const tracer = trace.getTracer('queue-consumer');

/**
 * Tempo, its span metrics and the Traces Drilldown count a span as failed only
 * by its status; the exception event alone leaves it unset.
 */
const recordFailure = (span: Span, error: unknown): void => {
    span.recordException(error as Exception);
    span.setStatus({
        code: SpanStatusCode.ERROR,
        ...(error instanceof Error && { message: error.message }),
    });
};

/**
 *
 * A generic, typed wrapper for tracing functions using OpenTelemetry.
 *
 * @param fn - The function to be traced.
 * @param fnName - The name of the function to be traced.
 *
 * @returns The wrapped function result.
 *
 */
export const traceWrapper =
    <T extends unknown[], U>(
        // eslint-disable-next-line @typescript-eslint/naming-convention
        function_: (..._: T) => U,
        functionName?: string,
    ): ((...__: T) => U) =>
    // eslint-disable-next-line @typescript-eslint/naming-convention
    (...arguments_: T): U =>
        tracer.startActiveSpan(
            // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
            functionName ?? function_.name ?? 'traceWrapper',
            (span) => {
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                let result: U | Promise<any>;

                // capture some metadata about the function call
                // eslint-disable-next-line @typescript-eslint/no-explicit-any, unicorn/no-for-each
                arguments_.forEach((argument: any) => {
                    // check if arg is of type Job or QueueEntity and add metadata
                    if (
                        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
                        argument?.constructor?.name === 'Job' &&
                        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
                        !!argument?.id
                    ) {
                        span.setAttribute(
                            'queue_processor_job_id',
                            // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
                            argument?.id,
                        );
                    } else if (
                        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
                        argument?.constructor?.name === 'QueueEntity' &&
                        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
                        !!argument?.uuid
                    ) {
                        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
                        span.setAttribute('queue_uuid', argument?.uuid);
                    }
                });

                try {
                    result = function_(...arguments_);

                    // if the result is a promise, we need to catch any
                    // exceptions and record them before ending the span
                    if (result instanceof Promise)
                        result
                            .catch((error: unknown) => {
                                recordFailure(span, error);
                            })
                            .finally(() => {
                                span.end();
                            });
                } catch (error) {
                    recordFailure(span, error);
                    throw error;
                } finally {
                    // @ts-expect-error result is intentionally possibly unassigned for Promise handling
                    if (!(result instanceof Promise)) span.end();
                }

                return result;
            },
        );

/**
 *
 * A decorator to wrap a method with the traceWrapper function.
 *
 * based on https://stackoverflow.com/questions/76342240/methoddecorator-classdecorator-types-have-no-intersection-why-is-it-still-a-u
 *
 */
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters
export function tracing<A extends unknown[], C>(
    traceName = '',
):
    | (MethodDecorator & ClassDecorator)
    | ((
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          target: Record<string | symbol, any>,
          propertyKey?: string | symbol,
          descriptor?: TypedPropertyDescriptor<(...arguments_: A) => C>,
      ) => void) {
    // @ts-expect-error complex decorator type that works at runtime
    return function (
        target: new (...arguments_: A) => C,
        propertyKey?: string | symbol,
        descriptor?: TypedPropertyDescriptor<(...arguments_: A) => C>,
    ):
        // eslint-disable-next-line @typescript-eslint/no-invalid-void-type
        | void
        | (new (...arguments_: A) => C)
        | TypedPropertyDescriptor<(...arguments_: A) => C> {
        const applyWrap = (
            _methodName: string | symbol,
            originalMethod: (...arguments_: A) => C,

            // eslint-disable-next-line unicorn/consistent-function-scoping
        ): ((...arguments_: A) => C) => {
            // eslint-disable-next-line @typescript-eslint/naming-convention
            return function (...arguments_: A): C {
                return traceWrapper(
                    // @ts-expect-error binding preserves 'this' context
                    originalMethod.bind(this),
                    traceName,
                )(...arguments_);
            };
        };

        if (propertyKey === undefined) {
            // Decorator is applied to all methods of a class
            // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
            for (const methodName of Reflect.ownKeys(target.prototype)) {
                // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
                const originalMethod: (...arguments_: A) => C =
                    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
                    target.prototype[methodName];
                if (typeof originalMethod === 'function') {
                    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
                    target.prototype[methodName] = applyWrap(
                        methodName,
                        originalMethod,
                    );
                }
            }
            return target;
        } else if (descriptor) {
            // Decorator is applied to a method
            // @ts-expect-error descriptor.value type assertion
            const originalMethod: (...arguments_: A) => C = descriptor.value;
            if (typeof originalMethod === 'function') {
                descriptor.value = applyWrap(propertyKey, originalMethod);
            }
            return descriptor;
        }
        return;
    };
}

const traceJob: MethodDecorator = (_target, _propertyKey, descriptor) => {
    const handler = descriptor.value as unknown as (
        job: Job,
        ...rest: unknown[]
    ) => unknown;

    const traced = function (
        this: unknown,
        job: Job,
        ...rest: unknown[]
    ): Promise<unknown> {
        const queue = job.queue.name;
        const name =
            job.name === '__default__'
                ? `process ${queue}`
                : `process ${queue} ${job.name}`;
        return tracer.startActiveSpan(
            name,
            {
                kind: SpanKind.CONSUMER,
                /* eslint-disable @typescript-eslint/naming-convention -- OpenTelemetry attribute names */
                attributes: {
                    'messaging.system': 'bull',
                    'messaging.operation.type': 'process',
                    'messaging.destination.name': queue,
                    'messaging.message.id': String(job.id),
                    'bull.job.name': job.name,
                    'bull.job.attempts_made': job.attemptsMade,
                },
                /* eslint-enable @typescript-eslint/naming-convention */
            },
            ROOT_CONTEXT,
            async (span) => {
                try {
                    return await Reflect.apply(handler, this, [job, ...rest]);
                } catch (error) {
                    recordFailure(span, error);
                    throw error;
                } finally {
                    span.end();
                }
            },
        );
    };

    // `@Process` stores its options as metadata on the handler function;
    // copy it so the order of the two decorators does not matter.
    for (const key of Reflect.getMetadataKeys(handler)) {
        Reflect.defineMetadata(key, Reflect.getMetadata(key, handler), traced);
    }
    descriptor.value = traced as unknown as typeof descriptor.value;
    return descriptor;
};

/**
 * Runs a Bull job handler in a span of its own, the root of the job's trace.
 * Bull calls handlers outside of any request, and the pg, Redis and HTTP
 * instrumentations only record inside a parent span, so a job without this
 * decorator leaves no trace of its queries and S3 calls.
 */
export function TraceJob(): MethodDecorator {
    return traceJob;
}
