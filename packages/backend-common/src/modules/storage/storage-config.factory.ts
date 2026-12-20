import { S3Client } from '@aws-sdk/client-s3';
import environment from '@backend-common/environment';

/**
 * Upper bound for S3 calls that only touch object metadata (delete, head,
 * tagging, list, bucket configuration). Their duration does not depend on the
 * object size, so a call that takes this long means the storage is stalled.
 *
 * Deliberately not set on the clients themselves: GetObject/PutObject move
 * multi-GB bodies and must stay unbounded. The SDK's `requestTimeout` runs
 * until the response headers arrive (after the whole upload), and
 * `socketTimeout` fires when a slow consumer pauses a download stream.
 */
export const S3_METADATA_TIMEOUT_MS = 30_000;

/** Options for `client.send()` on metadata-only S3 commands. */
export const metadataRequestOptions = (): { abortSignal: AbortSignal } => ({
    abortSignal: AbortSignal.timeout(S3_METADATA_TIMEOUT_MS),
});

export interface S3ClientContainer {
    external: S3Client;
    internal: S3Client;
}

/**
 * The S3 address clients outside the cluster use (browser, CLI).
 *
 * `S3_ENDPOINT` may be a bare host name; the protocol (and in development
 * the port 9000) is filled in.
 */
export const resolveExternalS3Endpoint = (): string => {
    let externalEndpoint = environment.S3_ENDPOINT;
    if (
        !externalEndpoint.startsWith('http://') &&
        !externalEndpoint.startsWith('https://')
    ) {
        const externalProtocol = environment.DEV ? 'http' : 'https';
        externalEndpoint = `${externalProtocol}://${environment.S3_ENDPOINT}`;
    }

    try {
        const url = new URL(externalEndpoint);
        if (environment.DEV && !url.port) {
            url.port = '9000';
        }
        // Remove trailing slash to be safe
        externalEndpoint = url.toString().replace(/\/$/, '');
    } catch {
        // ignore if invalid URL, S3Client will throw later
    }
    return externalEndpoint;
};

/**
 * The S3 address the API and the queue consumer use. Without
 * `S3_ENDPOINT_INTERNAL` it is SeaweedFS's service on its default port, or on
 * other storage the external address.
 */
export const resolveInternalS3Endpoint = (): string => {
    const configured = environment.S3_ENDPOINT_INTERNAL;
    const isSeaweedFs = environment.STORAGE_BACKEND === 'seaweedfs';
    if (configured === undefined && !isSeaweedFs) {
        return resolveExternalS3Endpoint();
    }

    let internalEndpoint = configured ?? 'seaweedfs:9000';
    if (
        !internalEndpoint.startsWith('http://') &&
        !internalEndpoint.startsWith('https://')
    ) {
        internalEndpoint = `http://${internalEndpoint}`;
    }
    try {
        const url = new URL(internalEndpoint);
        if (isSeaweedFs && !url.port) {
            url.port = '9000';
        }
        internalEndpoint = url.toString().replace(/\/$/, '');
    } catch {
        // ignore if invalid URL
    }
    return internalEndpoint;
};

export const S3ClientFactory = {
    provide: 'S3_CLIENTS',
    useFactory: (): S3ClientContainer => {
        const credentials = {
            accessKeyId: environment.S3_ACCESS_KEY,
            secretAccessKey: environment.S3_SECRET_KEY,
        };
        const region = environment.S3_REGION;

        return {
            external: new S3Client({
                endpoint: resolveExternalS3Endpoint(),
                credentials,
                region,
                forcePathStyle: true,
            }),
            internal: new S3Client({
                endpoint: resolveInternalS3Endpoint(),
                credentials,
                region,
                forcePathStyle: true,
            }),
        };
    },
};
