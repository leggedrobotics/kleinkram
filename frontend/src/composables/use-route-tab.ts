import {
    computed,
    type ComputedRef,
    type MaybeRefOrGetter,
    toValue,
    type WritableComputedRef,
} from 'vue';
import { type LocationQuery, useRoute, useRouter } from 'vue-router';

export const TAB_QUERY_KEY = 'tab';

interface RouteTabOptions<T extends string> {
    /**
     * Whether a tab can be shown right now. One that cannot (its data is still
     * loading, or the file has none) shows the default tab, while the URL keeps
     * the requested one so the tab opens as soon as it becomes available.
     */
    isAvailable?: (tab: T) => boolean;
    /** Query keys that belong to one tab's content, dropped when switching. */
    dropOnSwitch?: readonly string[];
}

/**
 * Keeps the open tab of a page in `?tab=`, so reloading, sharing the link or
 * going Back opens the same tab. The default tab stays out of the URL, and
 * switching tabs adds a history entry.
 */
export function useRouteTab<T extends string>(
    tabs: readonly T[],
    defaultTab: MaybeRefOrGetter<T>,
    options: RouteTabOptions<T> = {},
): {
    /** The tab on screen; assigning it opens another tab. */
    tab: WritableComputedRef<T>;
    /** The tab the URL asks for, even while it cannot be shown. */
    requestedTab: ComputedRef<T>;
    /** Opens a tab; resolves once the URL shows it. */
    openTab: (name: T) => Promise<void>;
} {
    const route = useRoute();
    const router = useRouter();

    const requestedTab = computed<T>(() => {
        const value = route.query[TAB_QUERY_KEY];
        return tabs.find((tab) => tab === value) ?? toValue(defaultTab);
    });

    const openTab = async (name: T): Promise<void> => {
        if (name === requestedTab.value) return;
        const query: LocationQuery = { ...route.query };
        for (const key of options.dropOnSwitch ?? []) {
            // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
            delete query[key];
        }
        if (name === toValue(defaultTab)) {
            // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
            delete query[TAB_QUERY_KEY];
        } else {
            query[TAB_QUERY_KEY] = name;
        }
        await router.push({ query });
    };

    const tab = computed<T>({
        get: () => {
            const requested = requestedTab.value;
            return (options.isAvailable?.(requested) ?? true)
                ? requested
                : toValue(defaultTab);
        },
        set: (name) => {
            void openTab(name);
        },
    });

    return { tab, requestedTab, openTab };
}
