<template>
    <base-dialog
        ref="dialogRef"
        v-model:error="errorMessage"
        :busy="running"
        size="sm"
        :submit-disabled="!confirmed || running"
        @submit="confirm"
    >
        <template #title>Delete file</template>
        <template #content>
            <p v-if="versionSizes.length > 1" class="q-mt-none q-mb-sm">
                Deletes all {{ versionSizes.length }} versions ({{
                    formatSize(totalSize)
                }}).
            </p>
            <label :for="inputId" class="confirm-label">
                Type <b>{{ filename }}</b> to confirm. This can't be undone.
            </label>
            <q-input
                v-model="fileNameCheck"
                no-error-icon
                :for="inputId"
                outlined
                dense
                autofocus
                autocomplete="off"
            />
        </template>

        <template #actions>
            <span class="disabled-reason">
                <dialog-action
                    :disable="!confirmed"
                    label="Delete file"
                    danger
                    :loading="running"
                    @click="confirm"
                />
                <q-tooltip v-if="!confirmed"
                    >Type the file name to confirm</q-tooltip
                >
            </span>
        </template>
    </base-dialog>
</template>
<script setup lang="ts">
import DialogAction from 'components/common/dialog-action.vue';
import { useDialogPluginComponent } from 'quasar';
import { useDialogAction } from 'src/composables/use-dialog-action';
import BaseDialog from 'src/dialogs/base-dialog.vue';
import { formatSize } from 'src/services/general-formatting';
import { computed, ref, useId } from 'vue';

const { dialogRef, onDialogOK } = useDialogPluginComponent();
const { running, errorMessage, run } = useDialogAction(onDialogOK);
const confirm = (): Promise<void> => run(action);
const fileNameCheck = ref('');
const inputId = `confirm-delete-file-${useId()}`;

const {
    filename,
    action,
    versionSizes = [],
} = defineProps<{
    /** The request to run on confirm; the dialog closes when it succeeds */
    action: () => Promise<unknown>;
    filename: string;
    /** The sizes of all versions of the file, where they are known */
    versionSizes?: number[];
}>();

const totalSize = computed(() =>
    versionSizes.reduce((sum, size) => sum + size, 0),
);
const confirmed = computed(() => fileNameCheck.value === filename);
</script>

<style scoped>
.confirm-label {
    display: block;
    margin-bottom: 4px;
    overflow-wrap: anywhere;
}
</style>
