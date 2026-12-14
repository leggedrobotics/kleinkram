<template>
    <base-dialog
        ref="dialogRef"
        v-model:error="errorMessage"
        :busy="running"
        size="sm"
    >
        <template #title>Sign out all logins</template>
        <template #subtitle>{{ user.name }}</template>
        <template #content>
            <p class="q-ma-none">
                Ends every browser and Kleinkram CLI login of {{ firstName }} at
                once, for example when they leave. They can sign in again if
                their account still has access.
            </p>
            <q-checkbox
                v-model="revokeApiKeys"
                class="q-mt-sm"
                label="Also revoke personal API keys"
            />
            <p class="sign-out-user__note">
                Revoked keys stop working at once and cannot be restored. Keys
                of running actions are not affected.
            </p>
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
import DialogAction from 'components/common/dialog-action.vue';
import { useDialogPluginComponent } from 'quasar';
import { useDialogAction } from 'src/composables/use-dialog-action';
import BaseDialog from 'src/dialogs/base-dialog.vue';
import { computed, ref } from 'vue';

const { user, action } = defineProps<{
    user: { uuid: string; name: string };
    /** The request to run on confirm; the dialog closes when it succeeds */
    action: (revokeApiKeys: boolean) => Promise<unknown>;
}>();

const { dialogRef, onDialogOK } = useDialogPluginComponent();
const { running, errorMessage, run } = useDialogAction(onDialogOK);

const revokeApiKeys = ref(false);
const firstName = computed(() => user.name.split(' ')[0] ?? user.name);

const confirm = (): Promise<void> => run(() => action(revokeApiKeys.value));
</script>

<style scoped>
.sign-out-user__note {
    margin: 4px 0 0;
    color: #616161;
    font-size: 0.875rem;
}
</style>
