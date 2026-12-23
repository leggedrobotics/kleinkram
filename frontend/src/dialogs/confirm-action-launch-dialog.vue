<template>
    <base-dialog
        ref="dialogRef"
        v-model:error="errorMessage"
        :busy="running"
        size="sm"
    >
        <template #title>{{ title }}</template>
        <template #content>
            <p v-if="runCount > 1" class="q-ma-none">
                <b>{{ templateName }}</b> runs once on each of the
                {{ runCount }} selected missions.
            </p>
            <p
                v-if="access !== 'read'"
                class="q-mb-none"
                :class="{ 'q-mt-sm': runCount > 1, 'q-mt-none': runCount <= 1 }"
            >
                This action has <b>{{ access }}</b> access:
                {{
                    access === 'delete'
                        ? 'it can delete any file in this project.'
                        : 'it can change or overwrite files in this project.'
                }}
            </p>
        </template>
        <template #actions>
            <dialog-action
                :label="confirmLabel"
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
import { computed } from 'vue';

const { dialogRef, onDialogOK } = useDialogPluginComponent();
const { running, errorMessage, run } = useDialogAction(onDialogOK);
const confirm = (): Promise<void> => run(action);

const {
    action,
    access,
    runCount = 1,
    templateName = '',
} = defineProps<{
    /** The request to run on confirm; the dialog closes when it succeeds */
    action: () => Promise<unknown>;
    /** The project rights the action runs with */
    access: 'read' | 'write' | 'delete';
    /** How many runs the request starts, one per mission */
    runCount?: number;
    templateName?: string;
}>();

const title = computed(() =>
    runCount > 1 ? `Start ${String(runCount)} runs?` : 'Run action?',
);
const confirmLabel = computed(() =>
    runCount > 1 ? `Start ${String(runCount)} runs` : 'Run action',
);
</script>
