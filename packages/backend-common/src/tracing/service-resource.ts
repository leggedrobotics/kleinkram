/**
 * The OpenTelemetry resource of the API server and the queue consumer. Their
 * `instrumentation.ts` loads it before the application, so it imports nothing
 * from Kleinkram.
 */
import {
    defaultResource,
    resourceFromAttributes,
    type Resource,
} from '@opentelemetry/resources';
import {
    ATTR_SERVICE_NAME,
    ATTR_SERVICE_NAMESPACE,
    ATTR_SERVICE_VERSION,
} from '@opentelemetry/semantic-conventions';

export const SERVICE_NAMESPACE = 'kleinkram';

/**
 * Pass the result to `NodeSDK` as `resource`, and leave its `serviceName`
 * unset. The SDK merges the detected attributes over `resource` but
 * `serviceName` over everything, so only this way `OTEL_SERVICE_NAME` and
 * `OTEL_RESOURCE_ATTRIBUTES` override the values set here. The deployment
 * environment comes from there as well
 * (`deployment.environment.name=production`).
 */
export function serviceResource(
    serviceName: string,
    serviceVersion: string,
): Resource {
    return defaultResource().merge(
        resourceFromAttributes({
            [ATTR_SERVICE_NAME]: serviceName,
            [ATTR_SERVICE_NAMESPACE]: SERVICE_NAMESPACE,
            ...(serviceVersion
                ? { [ATTR_SERVICE_VERSION]: serviceVersion }
                : {}),
        }),
    );
}
