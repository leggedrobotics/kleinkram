import { AppFullscreen } from 'quasar';
import { computed, type ComputedRef, type Ref } from 'vue';

/**
 * Shows the element `root` on the whole screen and back. Quasar's fullscreen
 * moves menus and tooltips into the fullscreen element, where the browser's
 * own API would leave them outside of it, unseen.
 */
export function usePreviewFullscreen(root: Ref<HTMLElement | null>): {
    isFullscreen: ComputedRef<boolean>;
    toggleFullscreen: () => void;
} {
    const isFullscreen = computed(
        () =>
            AppFullscreen.isActive &&
            root.value !== null &&
            AppFullscreen.activeEl === root.value,
    );
    const toggleFullscreen = (): void => {
        if (!root.value) return;
        AppFullscreen.toggle(root.value).catch(() => {
            // Refused, e.g. in an iframe without permission: stay inline
        });
    };
    return { isFullscreen, toggleFullscreen };
}
