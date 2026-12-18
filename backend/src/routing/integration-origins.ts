import environment from '@kleinkram/backend-common/environment';
import { CorsOptions } from '@nestjs/common/interfaces/external/cors-options.interface';

/**
 * Web apps outside Kleinkram's own origins that call its integration routes.
 * See https://docs.foxglove.dev/docs/visualization/connecting/live-data#cross-origin-resource-sharing-cors-setup
 */
const FOXGLOVE_ORIGINS = [
    'https://app.foxglove.dev',
    'https://embed.foxglove.dev',
];

/** Origin of the configured Lichtblick web app, if any. */
export const lichtblickOrigin = (): string | undefined => {
    const url = environment.LICHTBLICK_URL;
    if (url === '') return undefined;
    try {
        return new URL(url).origin;
    } catch {
        return undefined;
    }
};

/** Viewers that open files through the signed links under `/integrations/foxglove/`. */
export const fileLinkOrigins = (): string[] => {
    const lichtblick = lichtblickOrigin();
    return lichtblick ? [...FOXGLOVE_ORIGINS, lichtblick] : FOXGLOVE_ORIGINS;
};

/**
 * CORS for one request. The integration routes are called by other web apps
 * without cookies; everything else only by Kleinkram's frontend and docs.
 */
export const corsOptionsFor = (url: string): CorsOptions => {
    if (url.startsWith('/integrations/foxglove/')) {
        return {
            origin: fileLinkOrigins(),
            methods: 'GET,HEAD',
            credentials: false,
            optionsSuccessStatus: 204,
        };
    }
    if (url.startsWith('/integrations/lichtblick/')) {
        const lichtblick = lichtblickOrigin();
        return {
            origin: lichtblick ? [lichtblick] : false,
            methods: 'GET,POST,PUT,DELETE',
            allowedHeaders: ['authorization', 'content-type', 'api-version'],
            credentials: false,
            optionsSuccessStatus: 204,
        };
    }
    return {
        origin: [environment.FRONTEND_URL, environment.DOCS_URL],
        methods: 'GET,HEAD,PUT,PATCH,POST,DELETE',
        credentials: true,
        optionsSuccessStatus: 204,
    };
};
