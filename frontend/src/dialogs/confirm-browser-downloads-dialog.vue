<template>
    <base-dialog ref="dialogRef" size="sm">
        <template #title>Download {{ count }} files?</template>
        <template #content>
            <p class="q-ma-none">
                Each file is saved to your Downloads folder on its own. For many
                files, the CLI is faster:
            </p>
            <copy-command :command="command" class="q-mt-md" />
        </template>
        <template #actions>
            <dialog-action label="Download" @click="onDialogOK" />
        </template>
    </base-dialog>
</template>

<script setup lang="ts">
/**
 * Asked before a browser without a folder picker starts one download per
 * file for a large selection.
 */
import CopyCommand from 'components/common/copy-command.vue';
import DialogAction from 'components/common/dialog-action.vue';
import { useDialogPluginComponent } from 'quasar';
import BaseDialog from 'src/dialogs/base-dialog.vue';

const { dialogRef, onDialogOK } = useDialogPluginComponent();

const { count, command } = defineProps<{
    count: number;
    command: string;
}>();
</script>
