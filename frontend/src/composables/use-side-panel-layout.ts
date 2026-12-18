import { useQuasar } from 'quasar';
import { computed } from 'vue';

/**
 * Below this width the details and tables of a page start to wrap and clip,
 * so a side panel that would leave less lies over the page instead.
 */
const MIN_PAGE_WIDTH = 1200;

/**
 * Layout of a side panel that shows more about the page next to it (metadata,
 * diagnostics): beside the page while both fit, over the page when they
 * do not, and full width on phones.
 */
export function useSidePanelLayout(width: number) {
    const $q = useQuasar();

    const panelWidth = computed(() => ($q.screen.xs ? $q.screen.width : width));
    const behavior = computed(() => ($q.screen.xs ? 'mobile' : 'desktop'));
    const overlay = computed(() => $q.screen.width - width < MIN_PAGE_WIDTH);

    return { panelWidth, behavior, overlay };
}
