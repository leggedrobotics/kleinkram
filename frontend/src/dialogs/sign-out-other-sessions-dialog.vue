<template>
    <base-dialog
        ref="dialogRef"
        v-model:error="errorMessage"
        :busy="running"
        size="sm"
    >
        <template #title>Sign out all other sessions</template>
        <template #content>
            <p v-if="count === 0" class="q-ma-none">
                You have no other sessions. This browser stays signed in.
            </p>
            <p v-else class="q-ma-none">
                This ends
                {{
                    count === 1
                        ? '1 other session'
                        : `${String(count)} other sessions`
                }}: other browsers and Kleinkram CLI logins. They need to log in
                again. This browser stays signed in.
            </p>
            <q-checkbox
                v-model="revokeApiKeys"
                class="q-mt-sm"
                :label="apiKeysLabel"
            />
        </template>
        <template #actions>
            <dialog-action
                :label="count === 0 ? 'Revoke keys' : 'Sign out'"
                danger
                :loading="running"
                :disable="count === 0 && !revokeApiKeys"
                @click="confirm"
            />
        </template>
    </base-dialog>
</template>

<script setup lang="ts">
import DialogAction from 'components/common/dialog-action.vue';
import { useDialogPluginComponent } from 'quasar';
import { useDialogAction } from 'src/composables/use-dialog-action';
import BaseDialog from 'src/dialogs/base-dialog.vue';
import { useActivePersonalKeyCount } from 'src/hooks/query-hooks';
import { computed, ref } from 'vue';

const { dialogRef, onDialogOK } = useDialogPluginComponent();
const { running, errorMessage, run } = useDialogAction(onDialogOK);

const { count, action } = defineProps<{
    /** The request to run on confirm; the dialog closes when it succeeds */
    action: (revokeApiKeys: boolean) => Promise<unknown>;
    count: number;
}>();

// With no other session, revoking the keys is what the dialog is opened for
const revokeApiKeys = ref(count === 0);

const activeKeys = useActivePersonalKeyCount();
const apiKeysLabel = computed(() => {
    const label =
        count === 0
            ? 'Revoke my personal API keys'
            : 'Also revoke my personal API keys';
    const keys = activeKeys.value;
    if (!keys) return label;
    return `${label} (${String(keys.count)}${keys.more ? '+' : ''} active)`;
});

const confirm = (): Promise<void> => run(() => action(revokeApiKeys.value));
</script>
