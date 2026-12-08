import environment from '@backend-common/environment';

/** Where the filer keeps S3 buckets, see `docker/seaweedfs-entrypoint.sh`. */
const BUCKETS_PATH = '/buckets';
const FILER_PORT = '8888';
const TIMEOUT_MS = 30_000;

/**
 * The filer of the SeaweedFS server. Without `S3_FILER_ENDPOINT` it is expected
 * next to the S3 gateway, on its default port.
 */
export const filerEndpoint = (): string => {
    const configured = environment.S3_FILER_ENDPOINT;
    const base =
        configured ?? environment.S3_ENDPOINT_INTERNAL ?? 'seaweedfs:9000';
    const url = new URL(base.includes('://') ? base : `http://${base}`);
    if (configured === undefined) url.port = FILER_PORT;
    return url.origin;
};

/**
 * The gRPC address of the filer: SeaweedFS listens for gRPC on its HTTP port
 * plus 10000 unless told otherwise.
 */
export const filerGrpcAddress = (): string => {
    const url = new URL(filerEndpoint());
    const httpPort = Number(url.port || FILER_PORT);
    return `${url.hostname}:${(httpPort + 10_000).toString()}`;
};

/**
 * Renames an object through the SeaweedFS filer, for which a bucket is a
 * directory. Unlike an S3 copy this is a single metadata operation, whatever
 * the size of the object.
 *
 * @returns true, or throws
 */
export const renameInFiler = async (
    bucket: string,
    source: string,
    target: string,
): Promise<boolean> => {
    const path = (key: string): string =>
        `${BUCKETS_PATH}/${bucket}/${encodeURIComponent(key)}`;
    const url = new URL(`${filerEndpoint()}${path(target)}`);
    url.searchParams.set('mv.from', path(source));

    const response = await fetch(url, {
        method: 'POST',
        signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
        throw new Error(`the filer answered ${response.status.toString()}`);
    }
    return true;
};
