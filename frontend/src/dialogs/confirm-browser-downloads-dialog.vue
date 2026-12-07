<template>
    <base-dialog ref="dialogRef" size="sm">
        <template #title>Download {{ count }} files?</template>
        <template #content>
            <p class="q-ma-none">
                Each file is saved to your Downloads folder on its own. For many
                files, the CLI is faster:
            </p>
            <div class="cli-command">
                <code class="cli-command__text">{{ command }}</code>
                <q-btn
                    flat
                    dense
                    round
                    size="sm"
                    :icon="copied ? 'sym_o_check' : 'sym_o_content_copy'"
                    aria-label="Copy command"
                    @click="copy"
                >
                    <q-tooltip>Copy command</q-tooltip>
                </q-btn>
            </div>
        </template>
        <template #actions>
            <q-btn
                flat
                no-caps
                label="Download"
                class="bg-button-primary"
                @click="onDialogOK"
            />
        </template>
    </base-dialog>
</template>

<script setup lang="ts">
/**
 * Asked before a browser without a folder picker starts one download per
 * file for a large selection.
 */
import { copyToClipboard, useDialogPluginComponent } from 'quasar';
import BaseDialog from 'src/dialogs/base-dialog.vue';
import { ref } from 'vue';

const { dialogRef, onDialogOK } = useDialogPluginComponent();

const { count, command } = defineProps<{
    count: number;
    command: string;
}>();

const copied = ref(false);
const copy = async (): Promise<void> => {
    await copyToClipboard(command);
    copied.value = true;
};
</script>

<style scoped>
/* $layer-01 and $border-subtle-00 */
.cli-command {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 12px;
    padding: 4px 4px 4px 10px;
    background: #f4f4f4;
    border: 1px solid #e0e0e0;
    border-radius: 4px;
}

.cli-command__text {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    font-size: 12px;
    text-overflow: ellipsis;
    white-space: nowrap;
}
</style>
