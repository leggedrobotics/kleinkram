<template>
    <base-dialog
        ref="dialogRef"
        v-model:error="errorMessage"
        size="sm"
        :busy="saving"
        :submit-disabled="unchanged || saving"
        @submit="save"
    >
        <template #title>Change visibility</template>
        <template #subtitle>{{ template.name }}</template>
        <template #content>
            <p class="q-mt-none">Who can see and run it:</p>
            <q-option-group
                v-model="visibility"
                :options="options"
                :disable="saving"
            />
            <p v-if="hidesTriggers" class="q-mt-md q-mb-none text-grey-8">
                Used by {{ template.triggerCount }}
                {{ template.triggerCount === 1 ? 'trigger' : 'triggers' }}.
                Triggers set up by users who no longer see it stop working.
            </p>
        </template>
        <template #actions>
            <span class="disabled-reason">
                <dialog-action
                    label="Change visibility"
                    :disable="unchanged"
                    :loading="saving"
                    @click="save"
                />
                <q-tooltip v-if="unchanged"
                    >Choose another visibility</q-tooltip
                >
            </span>
        </template>
    </base-dialog>
</template>

<script setup lang="ts">
import type { ActionTemplateDto } from '@kleinkram/api-dto/types/actions/action-template.dto';
import { TemplateVisibility } from '@kleinkram/shared';
import DialogAction from 'components/common/dialog-action.vue';
import { useDialogPluginComponent } from 'quasar';
import { useChangeTemplateVisibility } from 'src/composables/use-action-mutations';
import BaseDialog from 'src/dialogs/base-dialog.vue';
import { getDialogError, type DialogError } from 'src/services/error-handling';
import { notify } from 'src/services/notify';
import { ownerOnlyLabel } from 'src/services/template-owner';
import { computed, ref } from 'vue';

const { template } = defineProps<{ template: ActionTemplateDto }>();
defineEmits([...useDialogPluginComponent.emits]);
const { dialogRef, onDialogOK } = useDialogPluginComponent();

const visibility = ref<TemplateVisibility>(template.visibility);
const saving = ref(false);
const errorMessage = ref<DialogError>('');
const { mutateAsync: changeVisibility } = useChangeTemplateVisibility();

const options = [
    { label: 'Everyone', value: TemplateVisibility.EVERYONE },
    { label: ownerOnlyLabel(template.owner), value: TemplateVisibility.OWNER },
];
const unchanged = computed(() => visibility.value === template.visibility);
const hidesTriggers = computed(
    () =>
        visibility.value === TemplateVisibility.OWNER &&
        !unchanged.value &&
        template.triggerCount > 0,
);

async function save(): Promise<void> {
    if (unchanged.value || saving.value) return;
    saving.value = true;
    errorMessage.value = '';
    let updated: ActionTemplateDto;
    try {
        updated = await changeVisibility({
            uuid: template.uuid,
            visibility: visibility.value,
        });
    } catch (error: unknown) {
        errorMessage.value = getDialogError(error);
        return;
    } finally {
        saving.value = false;
    }
    notify.success('Visibility changed');
    onDialogOK(updated);
}
</script>
