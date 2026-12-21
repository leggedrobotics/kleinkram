import logger from '@/logger';
import env from '@kleinkram/backend-common/environment';
import { ForbiddenException, Injectable, NestMiddleware } from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** The origin of a configured URL, or undefined if it is not a URL. */
const originOf = (url: string): string | undefined => {
    try {
        return new URL(url).origin;
    } catch {
        return undefined;
    }
};

/**
 * Origins whose pages may send state-changing requests: the web app and the
 * API itself (Swagger UI). The docs only read from the API.
 */
export const trustedOrigins = (): Set<string> =>
    new Set(
        [env.FRONTEND_URL, env.BACKEND_URL]
            .map((url) => originOf(url))
            .filter((origin) => origin !== undefined),
    );

const headerValue = (value: string | string[] | undefined): string =>
    (Array.isArray(value) ? value[0] : value) ?? '';

/**
 * Whether a browser sent this request from a page the API does not trust,
 * following the algorithm of Go's `http.CrossOriginProtection`.
 *
 * - Safe methods pass: they must not change state.
 * - `Sec-Fetch-Site: same-origin` or `none` (typed into the address bar)
 *   passes.
 * - Otherwise the `Origin` must be trusted. The web app runs on a sibling
 *   subdomain, so its requests are `same-site` and are told apart from other
 *   pages of the site by their `Origin`.
 * - A request with neither header comes from a client that is not a browser
 *   (CLI, SDK, webhooks), which carries no ambient cookies to abuse. Browsers
 *   send `Origin` on every cross-origin request with an unsafe method.
 * - `Origin: null` (sandboxed frames, some redirects) is never trusted.
 */
export const isUntrustedCrossOriginRequest = (
    request: Pick<Request, 'method' | 'headers'>,
    trusted: Set<string>,
): boolean => {
    if (SAFE_METHODS.has(request.method.toUpperCase())) return false;

    const fetchSite = headerValue(request.headers['sec-fetch-site']);
    if (fetchSite === 'same-origin' || fetchSite === 'none') return false;

    const origin = headerValue(request.headers.origin);
    if (fetchSite === '' && origin === '') return false;

    return !trusted.has(origin);
};

/**
 * Rejects state-changing requests that browsers send from untrusted origins,
 * with 403. Cookies are `SameSite=Strict`, but every subdomain of the site
 * counts as same-site and would send them along.
 */
@Injectable()
export class CrossOriginProtectionMiddleware implements NestMiddleware {
    private readonly trusted = trustedOrigins();

    use(request: Request, _response: Response, next: NextFunction): void {
        if (isUntrustedCrossOriginRequest(request, this.trusted)) {
            logger.warn(
                `Blocked cross-origin request: endpoint="${request.method} ${request.path}" origin="${headerValue(request.headers.origin)}" sec-fetch-site="${headerValue(request.headers['sec-fetch-site'])}"`,
            );
            throw new ForbiddenException('Cross-origin request blocked');
        }
        next();
    }
}
