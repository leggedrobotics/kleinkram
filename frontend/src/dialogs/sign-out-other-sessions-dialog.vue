<template>
    <base-dialog
        ref="dialogRef"
        v-model:error="errorMessage"
        :busy="running"
        size="sm"
    >
        <template #title>Sign out all other sessions</template>
        <template #content>
            <p class="q-ma-none">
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
                label="Sign out"
                danger
                :loading="running"
                @click="confirm"
            />
        </template>
    </base-dialog>
</template>

<script setup lang="ts">
import { PersonalApiKeyStatus } from '@kleinkram/shared';
import { useQuery } from '@tanstack/vue-query';
import DialogAction from 'components/common/dialog-action.vue';
import { useDialogPluginComponent } from 'quasar';
import { useDialogAction } from 'src/composables/use-dialog-action';
import BaseDialog from 'src/dialogs/base-dialog.vue';
import { getPersonalApiKeys } from 'src/services/queries/api-key';
import { computed, ref } from 'vue';

/** A user has few keys; the list puts the active ones first. */
const KEYS_COUNTED = 100;

const { dialogRef, onDialogOK } = useDialogPluginComponent();
const { running, errorMessage, run } = useDialogAction(onDialogOK);

const { count, action } = defineProps<{
    /** The request to run on confirm; the dialog closes when it succeeds */
    action: (revokeApiKeys: boolean) => Promise<unknown>;
    count: number;
}>();

const revokeApiKeys = ref(false);

const { data: keys } = useQuery({
    queryKey: ['personal-api-keys', 0, KEYS_COUNTED],
    queryFn: () => getPersonalApiKeys(KEYS_COUNTED, 0),
});
const activeKeyCount = computed(
    () =>
        keys.value?.data.filter(
            (key) => key.status === PersonalApiKeyStatus.ACTIVE,
        ).length,
);
const apiKeysLabel = computed(() =>
    activeKeyCount.value === undefined
        ? 'Also revoke my personal API keys'
        : `Also revoke my personal API keys (${String(activeKeyCount.value)} active)`,
);

const confirm = (): Promise<void> => run(() => action(revokeApiKeys.value));
</script>
