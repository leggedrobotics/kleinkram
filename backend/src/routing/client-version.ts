import { appVersion } from '@/app-version';
import { Response } from 'express';

/**
 * Oldest client version the API accepts. Sent on every response in
 * `kleinkram-min-client-version` and published to the CLI through
 * `GET /cli/config`.
 */
export const MIN_CLIENT_VERSION = '0.67.0';

/** Request header in which the CLI and the SDK name their version. */
export const CLIENT_VERSION_HEADER = 'kleinkram-client-version';

/** Response header with the version the API runs. */
export const SERVER_VERSION_HEADER = 'kleinkram-version';

/** Response header with {@link MIN_CLIENT_VERSION}. */
export const MIN_CLIENT_VERSION_HEADER = 'kleinkram-min-client-version';

/**
 * Sets the version headers and makes them, `Date` and any `extraExposed`
 * headers readable by the web app, which runs on another origin.
 */
export function setVersionHeaders(
    response: Response,
    ...extraExposed: string[]
): void {
    response.header(SERVER_VERSION_HEADER, appVersion);
    response.header(MIN_CLIENT_VERSION_HEADER, MIN_CLIENT_VERSION);
    response.header(
        'Access-Control-Expose-Headers',
        [
            SERVER_VERSION_HEADER,
            MIN_CLIENT_VERSION_HEADER,
            'Date',
            ...extraExposed,
        ].join(', '),
    );
}
