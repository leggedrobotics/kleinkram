import { watch, type Ref } from 'vue';

/** Restores and uploads replace the contents without changing the file UUID. */
export function watchFilePreview<
    T extends { uuid: string; versionUuid?: string },
>(
    file: Readonly<Ref<T | undefined>>,
    reset: () => void,
    load: (current: T, isStale: () => boolean) => Promise<void>,
): void {
    watch(
        [file, () => file.value?.uuid, () => file.value?.versionUuid],
        async (
            [current, uuid, version],
            [, previousUuid, previousVersion],
            onCleanup,
        ) => {
            if (uuid !== previousUuid || version !== previousVersion) reset();
            if (!current) return;

            let stale = false;
            onCleanup(() => {
                stale = true;
            });
            await load(current, () => stale);
        },
        { immediate: true },
    );
}
