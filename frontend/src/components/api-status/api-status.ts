import { computed } from 'vue';

import { apiReachable, kleinkramVersion } from 'src/api/axios';
// eslint-disable-next-line @typescript-eslint/naming-convention
import BUILD_INFO from 'src/build';

export type ApiStatus =
    | { kind: 'ok' }
    | { kind: 'unreachable' }
    | { kind: 'updated'; version: string };

const parseVersion = (version: string): number[] =>
    version
        .split('.')
        .slice(0, 3)
        .map((part) => Number.parseInt(part, 10) || 0);

/**
 * Whether version `a` is newer than version `b` (both `x.y.z`; a suffix
 * such as `.dev` is ignored).
 */
export const isNewerVersion = (a: string, b: string): boolean => {
    const [pa, pb] = [parseVersion(a), parseVersion(b)];
    for (let index = 0; index < 3; index++) {
        const difference = (pa[index] ?? 0) - (pb[index] ?? 0);
        if (difference !== 0) return difference > 0;
    }
    return false;
};

/**
 * What the app should tell the user about the API. `updated` means the API
 * runs a newer version than this page, so a reload loads the new frontend.
 * An older API (frontend deployed first) is not shown: a reload would not
 * help.
 */
export const apiStatus = computed<ApiStatus>(() => {
    if (!apiReachable.value) return { kind: 'unreachable' };
    const version = kleinkramVersion.value;
    if (version !== undefined && isNewerVersion(version, BUILD_INFO.version))
        return { kind: 'updated', version };
    return { kind: 'ok' };
});

export const STATUS_PAGE_URL =
    'https://uptime.leggedrobotics.com/status/kleinkram';

export const reloadPage = (): void => {
    globalThis.location.reload();
};
