import type { OnlineManager } from '@tanstack/vue-query';
import { type Ref, watch } from 'vue';

/**
 * Makes TanStack Query treat the app as offline while the API is unreachable
 * or the browser has no connection. Offline, queries, their retries and their
 * `refetchInterval` polls wait instead of sending requests, and they resume
 * on their own once both are back. The browser's `online` event alone does
 * not bring queries back while the API still has not answered.
 */
export const connectOnlineManager = (
    manager: Pick<OnlineManager, 'setEventListener'>,
    apiReachable: Ref<boolean>,
    window?: Pick<Window, 'addEventListener' | 'removeEventListener'>,
): void => {
    manager.setEventListener((setOnline) => {
        let browserOnline = true;
        const update = (): void => {
            setOnline(browserOnline && apiReachable.value);
        };
        const onOnline = (): void => {
            browserOnline = true;
            update();
        };
        const onOffline = (): void => {
            browserOnline = false;
            update();
        };

        window?.addEventListener('online', onOnline);
        window?.addEventListener('offline', onOffline);
        // sync, so the query client never sees a stale state
        const stopWatch = watch(apiReachable, update, { flush: 'sync' });
        update();

        return () => {
            stopWatch();
            window?.removeEventListener('online', onOnline);
            window?.removeEventListener('offline', onOffline);
        };
    });
};
