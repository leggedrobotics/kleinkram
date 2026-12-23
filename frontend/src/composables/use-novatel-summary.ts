import type { NovatelSummary } from 'src/services/log-preview';
import { loadNovatelSummary } from 'src/services/log-preview';
import type { Ref } from 'vue';
import { ref, watch } from 'vue';

/**
 * What `load` reads from a receiver log in the browser, again whenever the
 * URL changes; undefined while it is read or when there is no URL.
 */
export function useReceiverLogSummary<T>(
    load: (url: string, size: number) => Promise<T | undefined>,
    url: Ref<string | undefined>,
    size: Ref<number>,
): {
    summary: Ref<T | undefined>;
    failed: Ref<boolean>;
} {
    const summary = ref<T | undefined>(undefined) as Ref<T | undefined>;
    const failed = ref(false);

    watch(
        url,
        async (current) => {
            summary.value = undefined;
            failed.value = false;
            if (current === undefined) return;
            try {
                const loaded = await load(current, size.value);
                if (current !== url.value) return;
                summary.value = loaded;
                failed.value = loaded === undefined;
            } catch (error) {
                console.error(error);
                if (current === url.value) failed.value = true;
            }
        },
        { immediate: true },
    );

    return { summary, failed };
}

/**
 * Receiver, solution and track of a NovAtel log, read in the browser from the
 * head of the file and windows sampled across it. The message statistics are
 * stored at ingestion; this is what they do not hold.
 */
export const useNovatelSummary = (
    url: Ref<string | undefined>,
    size: Ref<number>,
): {
    summary: Ref<NovatelSummary | undefined>;
    failed: Ref<boolean>;
} => useReceiverLogSummary(loadNovatelSummary, url, size);
