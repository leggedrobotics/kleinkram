import { useReceiverLogSummary } from 'src/composables/use-novatel-summary';
import type { SbpSummary } from 'src/services/sbp-preview';
import { loadSbpSummary } from 'src/services/sbp-preview';
import type { Ref } from 'vue';

/** Fix modes and track of an SBP log, read in the browser. */
export const useSbpSummary = (
    url: Ref<string | undefined>,
    size: Ref<number>,
): {
    summary: Ref<SbpSummary | undefined>;
    failed: Ref<boolean>;
} => useReceiverLogSummary(loadSbpSummary, url, size);
