<template>
    <base-dialog
        ref="dialogRef"
        v-model:error="errorMessage"
        size="sm"
        :busy="running"
        :dirty="name !== apiKey.name"
        :submit-disabled="!canSave || running"
        @submit="save"
    >
        <template #title>Rename API key</template>
        <template #subtitle>{{ apiKey.displayHint }}</template>
        <template #content>
            <q-input
                v-model="name"
                outlined
                dense
                autofocus
                maxlength="100"
                aria-label="Name"
            />
        </template>
        <template #actions>
            <dialog-action
                label="Save"
                :disable="!canSave"
                :loading="running"
                @click="save"
            />
        </template>
    </base-dialog>
</template>

<script setup lang="ts">
import type { PersonalApiKeyDto } from '@kleinkram/api-dto/types/user/personal-api-key.dto';
import DialogAction from 'components/common/dialog-action.vue';
import { useDialogPluginComponent } from 'quasar';
import { useDialogAction } from 'src/composables/use-dialog-action';
import BaseDialog from 'src/dialogs/base-dialog.vue';
import { renamePersonalApiKey } from 'src/services/queries/api-key';
import { computed, ref } from 'vue';

const { apiKey } = defineProps<{ apiKey: PersonalApiKeyDto }>();
defineEmits([...useDialogPluginComponent.emits]);

const { dialogRef, onDialogOK } = useDialogPluginComponent();

const name = ref(apiKey.name);
const canSave = computed(
    () => name.value.trim() !== '' && name.value.trim() !== apiKey.name,
);

const { running, errorMessage, run } = useDialogAction(() => {
    onDialogOK();
});

const save = async (): Promise<void> => {
    if (!canSave.value) return;
    await run(() => renamePersonalApiKey(apiKey.uuid, name.value.trim()));
};
</script>
