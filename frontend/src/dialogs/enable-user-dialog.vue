<template>
    <base-dialog
        ref="dialogRef"
        v-model:error="errorMessage"
        :busy="running"
        size="sm"
    >
        <template #title>Enable {{ user.name }}?</template>
        <template #subtitle>{{ user.email }}</template>
        <template #content>
            <p class="q-ma-none">
                {{ user.name }} can sign in again, and their group memberships
                count again. Sessions, personal API keys and download links that
                ended when they were disabled stay revoked.
            </p>
            <p class="enable-user__note">
                Triggers still owned by them start running again.
            </p>
        </template>
        <template #actions>
            <dialog-action
                label="Enable user"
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
import { enableUser } from 'src/services/queries/user';

const { user } = defineProps<{
    user: { uuid: string; name: string; email: string };
}>();

const { dialogRef, onDialogOK } = useDialogPluginComponent();
const { running, errorMessage, run } = useDialogAction(onDialogOK);

const confirm = (): Promise<void> => run(() => enableUser(user.uuid));
</script>

<style scoped>
.enable-user__note {
    margin: 8px 0 0;
    color: #616161;
    font-size: 0.875rem;
}
</style>
