import { computed } from 'vue';

import { apiReachable, kleinkramVersion } from 'src/api/axios';
import { isNewerVersion } from 'src/services/client-version';
// eslint-disable-next-line @typescript-eslint/naming-convention
import BUILD_INFO from 'src/build';
import ENV from 'src/environment';

export type ApiStatus =
    | { kind: 'ok' }
    | { kind: 'unreachable' }
    | { kind: 'updated'; version: string };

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

export const STATUS_PAGE_URL = ENV.STATUS_PAGE_URL;

export const reloadPage = (): void => {
    globalThis.location.reload();
};
