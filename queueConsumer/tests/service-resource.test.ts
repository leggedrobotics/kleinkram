import { serviceResource } from '@kleinkram/backend-common/tracing/service-resource';
import { context, propagation, trace } from '@opentelemetry/api';
import { NodeSDK } from '@opentelemetry/sdk-node';
import {
    InMemorySpanExporter,
    SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace';
import {
    ATTR_DEPLOYMENT_ENVIRONMENT_NAME,
    ATTR_SERVICE_INSTANCE_ID,
    ATTR_SERVICE_NAME,
    ATTR_SERVICE_NAMESPACE,
    ATTR_SERVICE_VERSION,
    ATTR_TELEMETRY_SDK_LANGUAGE,
} from '@opentelemetry/semantic-conventions';

/**
 * Starts the SDK the way `instrumentation.ts` does and returns the resource
 * attributes of a span it exported.
 */
async function exportedResourceAttributes(): Promise<Record<string, unknown>> {
    const exporter = new InMemorySpanExporter();
    const processor = new SimpleSpanProcessor({ exporter });
    const sdk = new NodeSDK({
        resource: serviceResource('queue-consumer', '1.2.3'),
        autoDetectResources: true,
        spanProcessors: [processor],
        logRecordProcessors: [],
        instrumentations: [],
    });
    sdk.start();
    try {
        trace.getTracer('test').startSpan('job').end();
        await processor.forceFlush();
        const [span] = exporter.getFinishedSpans();
        expect(span).toBeDefined();
        await span.resource.waitForAsyncAttributes?.();
        return { ...span.resource.attributes };
    } finally {
        await sdk.shutdown();
        trace.disable();
        context.disable();
        propagation.disable();
    }
}

describe('Service Resource', () => {
    const originalEnvironment = process.env;

    beforeEach(() => {
        process.env = { ...originalEnvironment };
        delete process.env.OTEL_RESOURCE_ATTRIBUTES;
        delete process.env.OTEL_SERVICE_NAME;
    });

    afterEach(() => {
        process.env = originalEnvironment;
    });

    test('should set the service name, namespace and version', async () => {
        const attributes = await exportedResourceAttributes();

        expect(attributes).toMatchObject({
            [ATTR_SERVICE_NAME]: 'queue-consumer',
            [ATTR_SERVICE_NAMESPACE]: 'kleinkram',
            [ATTR_SERVICE_VERSION]: '1.2.3',
            [ATTR_TELEMETRY_SDK_LANGUAGE]: 'nodejs',
        });
        expect(attributes[ATTR_SERVICE_INSTANCE_ID]).toEqual(
            expect.any(String),
        );
        expect(attributes).not.toHaveProperty(ATTR_DEPLOYMENT_ENVIRONMENT_NAME);
    });

    test('if OTEL_RESOURCE_ATTRIBUTES is set, should add its attributes and override the version', async () => {
        process.env.OTEL_RESOURCE_ATTRIBUTES =
            'deployment.environment.name=production,service.version=custom';

        const attributes = await exportedResourceAttributes();

        expect(attributes).toMatchObject({
            [ATTR_SERVICE_NAME]: 'queue-consumer',
            [ATTR_SERVICE_NAMESPACE]: 'kleinkram',
            [ATTR_SERVICE_VERSION]: 'custom',
            [ATTR_DEPLOYMENT_ENVIRONMENT_NAME]: 'production',
        });
    });

    test('if OTEL_SERVICE_NAME is set, should use it as the service name', async () => {
        process.env.OTEL_SERVICE_NAME = 'kleinkram-worker';

        const attributes = await exportedResourceAttributes();

        expect(attributes[ATTR_SERVICE_NAME]).toBe('kleinkram-worker');
        expect(attributes[ATTR_SERVICE_NAMESPACE]).toBe('kleinkram');
    });

    test('if the version is empty, should leave service.version out', () => {
        expect(serviceResource('backend', '').attributes).not.toHaveProperty(
            ATTR_SERVICE_VERSION,
        );
    });
});
