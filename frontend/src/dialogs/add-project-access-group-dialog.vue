<template>
    <base-dialog
        ref="dialogRef"
        v-model:error="error"
        :busy="isPending"
        size="lg"
    >
        <template #title>Add projects to access group</template>

        <template #content>
            <AddProjectToAccessGroup
                ref="addProjectReference"
                v-model:count="count"
                :access-group-uuid="accessGroupUuid"
            />
        </template>

        <template #actions>
            <span class="disabled-reason">
                <dialog-action
                    :label="addLabel"
                    :disable="count === 0 || isPending"
                    :loading="isPending"
                    @click="add"
                />
                <q-tooltip v-if="count === 0"
                    >Select at least one project</q-tooltip
                >
            </span>
        </template>
    </base-dialog>
</template>
<script setup lang="ts">
import AddProjectToAccessGroup from 'components/add-project-access-group.vue';
import DialogAction from 'components/common/dialog-action.vue';
import { useDialogPluginComponent } from 'quasar';
import BaseDialog from 'src/dialogs/base-dialog.vue';
import { getDialogError, type DialogError } from 'src/services/error-handling';
import { computed, ref } from 'vue';

const { dialogRef, onDialogOK } = useDialogPluginComponent();

const addProjectReference = ref<
    InstanceType<typeof AddProjectToAccessGroup> | undefined
>(undefined);

const { accessGroupUuid } = defineProps<{
    accessGroupUuid: string;
}>();

const error = ref<DialogError>('');
const count = ref(0);
const isPending = ref(false);

// "Add project" for one, "Add 3 projects" for several
const addLabel = computed(() => {
    if (count.value === 0) return 'Add projects';
    if (count.value === 1) return 'Add project';
    return `Add ${String(count.value)} projects`;
});

const add = async (): Promise<void> => {
    if (!addProjectReference.value || count.value === 0) return;
    error.value = '';
    isPending.value = true;
    try {
        await addProjectReference.value.mutateAsync();
        onDialogOK();
    } catch (error_: unknown) {
        error.value = getDialogError(error_);
    } finally {
        isPending.value = false;
    }
};
</script>
