import type { NovatelSummary } from 'src/services/log-preview';
import { loadNovatelSummary } from 'src/services/log-preview';
import type { Ref } from 'vue';
import { ref, watch } from 'vue';

/**
 * Receiver, solution and track of a NovAtel log, read in the browser from the
 * head of the file and windows sampled across it. The message statistics are
 * stored at ingestion; this is what they do not hold.
 */
export function useNovatelSummary(
    url: Ref<string | undefined>,
    size: Ref<number>,
): {
    summary: Ref<NovatelSummary | undefined>;
    failed: Ref<boolean>;
} {
    const summary = ref<NovatelSummary | undefined>(undefined);
    const failed = ref(false);

    watch(
        url,
        async (current) => {
            summary.value = undefined;
            failed.value = false;
            if (current === undefined) return;
            try {
                const loaded = await loadNovatelSummary(current, size.value);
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
