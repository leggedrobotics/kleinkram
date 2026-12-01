import { Dialog } from 'quasar';
import ConfirmDialog from 'src/dialogs/confirm-dialog.vue';
import { onBeforeUnmount, onMounted, Ref } from 'vue';
import { onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router';

const CONFIRM_PROPS = {
    title: 'Discard Changes?',
    okLabel: 'Discard',
    cancelLabel: 'Keep Editing',
    danger: true,
};

/**
 * Asks before unsaved changes are lost: when leaving the page or switching to
 * another tab of it, and (with the question of the browser) when closing it.
 */
export function useUnsavedChanges(isDirty: Ref<boolean>): {
    /** Resolves to whether the changes may be discarded. */
    confirmDiscard: () => Promise<boolean>;
} {
    const confirmDiscard = (): Promise<boolean> =>
        new Promise((resolve) => {
            if (!isDirty.value) {
                resolve(true);
                return;
            }
            Dialog.create({
                component: ConfirmDialog,
                componentProps: CONFIRM_PROPS,
            })
                .onOk(() => {
                    resolve(true);
                })
                .onCancel(() => {
                    resolve(false);
                });
        });

    const onBeforeUnload = (event: BeforeUnloadEvent): void => {
        if (isDirty.value) event.preventDefault();
    };

    onMounted(() => {
        window.addEventListener('beforeunload', onBeforeUnload);
    });
    onBeforeUnmount(() => {
        window.removeEventListener('beforeunload', onBeforeUnload);
    });
    onBeforeRouteLeave(confirmDiscard);
    onBeforeRouteUpdate(confirmDiscard);

    return { confirmDiscard };
}
