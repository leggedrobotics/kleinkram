<template>
    <base-dialog ref="dialogRef" v-model:error="error" :busy="isPending">
        <template #title>Add users to access group</template>

        <template #content>
            <AddUserToAccessGroup
                ref="addUserReference"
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
                    >Select at least one user</q-tooltip
                >
            </span>
        </template>
    </base-dialog>
</template>
<script setup lang="ts">
import AddUserToAccessGroup from 'components/add-user-access-group.vue';
import DialogAction from 'components/common/dialog-action.vue';
import { useDialogPluginComponent } from 'quasar';
import BaseDialog from 'src/dialogs/base-dialog.vue';
import { getDialogError, type DialogError } from 'src/services/error-handling';
import { computed, ref } from 'vue';

const { dialogRef, onDialogOK } = useDialogPluginComponent();

const addUserReference = ref<
    InstanceType<typeof AddUserToAccessGroup> | undefined
>(undefined);

const { accessGroupUuid } = defineProps<{
    accessGroupUuid: string;
}>();

const error = ref<DialogError>('');
const count = ref(0);
const isPending = ref(false);

// "Add user" for one, "Add 3 users" for several
const addLabel = computed(() => {
    if (count.value === 0) return 'Add users';
    if (count.value === 1) return 'Add user';
    return `Add ${String(count.value)} users`;
});

const add = async (): Promise<void> => {
    if (!addUserReference.value || count.value === 0) return;
    error.value = '';
    isPending.value = true;
    try {
        await addUserReference.value.mutateAsync();
        onDialogOK();
    } catch (error_: unknown) {
        error.value = getDialogError(error_);
    } finally {
        isPending.value = false;
    }
};
</script>
