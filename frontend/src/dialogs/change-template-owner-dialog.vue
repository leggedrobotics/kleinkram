<template>
    <base-dialog
        ref="dialogRef"
        v-model:error="errorMessage"
        size="sm"
        :busy="saving"
        :submit-disabled="!newOwner || saving"
        @submit="save"
    >
        <template #title>Change owner</template>
        <template #subtitle>{{ template.name }}</template>
        <template #content>
            <div class="owner-row">
                <span class="owner-row__label">From</span>
                <q-icon :name="templateOwnerIcon(template)" size="18px" />
                <span>{{ ownerLabel(template) }}</span>
            </div>
            <div class="owner-row__label q-mt-md q-mb-xs">To</div>
            <template-owner-select
                v-model="newOwner"
                :exclude="template.owner?.uuid ?? undefined"
            />
            <p class="q-mt-lg q-mb-none text-grey-8">
                Applies to all versions.
            </p>
        </template>
        <template #actions>
            <span class="disabled-reason">
                <dialog-action
                    label="Change owner"
                    :disable="!newOwner"
                    :loading="saving"
                    @click="save"
                />
                <q-tooltip v-if="!newOwner">Choose the new owner</q-tooltip>
            </span>
        </template>
    </base-dialog>
</template>

<script setup lang="ts">
import type {
    ActionTemplateDto,
    TemplateOwnerOptionDto,
} from '@kleinkram/api-dto/types/actions/action-template.dto';
import { TemplateOwnerKind } from '@kleinkram/shared';
import TemplateOwnerSelect from 'components/actions/template-owner-select.vue';
import DialogAction from 'components/common/dialog-action.vue';
import { useDialogPluginComponent } from 'quasar';
import { useChangeTemplateOwner } from 'src/composables/use-action-mutations';
import BaseDialog from 'src/dialogs/base-dialog.vue';
import { getDialogError, type DialogError } from 'src/services/error-handling';
import { notify } from 'src/services/notify';
import { ownerLabel, templateOwnerIcon } from 'src/services/template-owner';
import { ref } from 'vue';

const { template } = defineProps<{ template: ActionTemplateDto }>();
defineEmits([...useDialogPluginComponent.emits]);
const { dialogRef, onDialogOK } = useDialogPluginComponent();

const newOwner = ref<TemplateOwnerOptionDto | null>(null);
const saving = ref(false);
const errorMessage = ref<DialogError>('');
const { mutateAsync: changeOwner } = useChangeTemplateOwner();

async function save(): Promise<void> {
    const owner = newOwner.value;
    if (!owner || saving.value) return;
    saving.value = true;
    errorMessage.value = '';
    let updated: ActionTemplateDto;
    try {
        updated = await changeOwner({
            uuid: template.uuid,
            owner:
                owner.kind === TemplateOwnerKind.PROJECT
                    ? { ownerProjectUuid: owner.uuid }
                    : { ownerGroupUuid: owner.uuid },
        });
    } catch (error: unknown) {
        errorMessage.value = getDialogError(error);
        return;
    } finally {
        saving.value = false;
    }
    notify.success('Owner changed');
    onDialogOK(updated);
}
</script>

<style scoped>
.owner-row {
    display: flex;
    gap: 8px;
    align-items: center;
}

.owner-row__label {
    font-weight: 500;
    min-width: 40px;
}
</style>
