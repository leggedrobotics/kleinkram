import { normalizeDockerNamespace } from '@kleinkram/validation/frontend';
import { useSystemSettings } from 'src/composables/use-foxglove-preview';
import { computed, type ComputedRef } from 'vue';

/**
 * The Docker Hub namespace action images must be in. Empty if any image is
 * allowed or the settings are not loaded yet; the API checks it either way.
 */
export const useDockerHubNamespace = (): ComputedRef<string> => {
    const { data: settings } = useSystemSettings();
    return computed(() =>
        normalizeDockerNamespace(settings.value?.dockerHubNamespace),
    );
};
