/**
 * Replaces the signed token of a download link (`/download/:token/:filename`)
 * in a path or URL, so that logs and traces do not hold a working link.
 *
 * Imports nothing, like `redis-statement`, so that the OpenTelemetry setup can
 * use it before any instrumented package is loaded.
 */
export const maskDownloadToken = (url: string): string =>
    url.replace(
        /^((?:[a-z][a-z\d+.-]*:\/\/[^/]*)?\/download\/)[^/?#]+/i,
        '$1***',
    );
