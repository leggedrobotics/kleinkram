<template>
    <base-dialog
        ref="dialogRef"
        v-model:error="errorMessage"
        :busy="isPending"
        :dirty="dirty"
        :submit-disabled="isPending || !hasFields"
        :cancel-label="hasFields ? 'Cancel' : 'Close'"
        @submit="saveMetadata"
    >
        <template #title>Edit Metadata</template>
        <template #content>
            <NoMetadataFields
                v-if="project && !hasFields && mission"
                :project-uuid="mission.project.uuid"
                @configure="onDialogOK"
            />
            <q-form v-else ref="formReference" greedy @submit.prevent>
                <select-mission-metadata
                    v-if="mission?.project?.uuid"
                    v-model:server-errors="serverErrors"
                    :project-uuid="mission.project.uuid"
                    :metadata-values="metadataValues"
                    @update:metadata-values="updateMetadataValues"
                />
            </q-form>
        </template>
        <template #actions>
            <q-btn
                v-if="hasFields"
                flat
                no-caps
                class="bg-button-primary"
                label="Save Metadata"
                :loading="isPending"
                @click="saveMetadata"
            />
        </template>
    </base-dialog>
</template>

<script setup lang="ts">
import type { FlatMissionDto } from '@kleinkram/api-dto/types/mission/mission.dto';
import { DataType } from '@kleinkram/shared';
import { useMutation, useQueryClient } from '@tanstack/vue-query';
import NoMetadataFields from 'components/no-metadata-fields.vue';
import SelectMissionMetadata from 'components/select-mission-metadata.vue';
import { Notify, QForm, useDialogPluginComponent } from 'quasar';
import BaseDialog from 'src/dialogs/base-dialog.vue';
import { useProjectQuery } from 'src/hooks/query-hooks';
import {
    getDialogErrorMessage,
    getFieldErrors,
} from 'src/services/error-handling';
import { toMetadataFormValue } from 'src/services/metadata-form-value';
import { updateMissionMetadata } from 'src/services/mutations/mission';
import { computed, ref, Ref, watch } from 'vue';

const { dialogRef, onDialogOK } = useDialogPluginComponent();

const properties = defineProps<{
    mission?: FlatMissionDto;
}>();

const queryClient = useQueryClient();

const { data: project } = useProjectQuery(
    computed(() => properties.mission?.project.uuid),
);
// while the project loads, the form is shown as before
const hasFields = computed(
    () => !project.value || project.value.metadataTypes.length > 0,
);

const metadataValues: Ref<Record<string, string>> = ref({});
const initialValues = ref('');
const errorMessage = ref('');
// errors the server reported per metadata type uuid
const serverErrors = ref<Record<string, string>>({});
const formReference = ref<QForm>();

/**
 * The DATE values as stored, by metadata type uuid. The date field only
 * holds the day: an unchanged value is sent as stored, so a time set by the
 * CLI (e.g. `2024-05-13T10:30:00Z`) is kept.
 */
const storedDates = ref<Record<string, { formValue: string; iso: string }>>({});
const withStoredDates = (
    values: Record<string, string>,
): Record<string, string> =>
    Object.fromEntries(
        Object.entries(values).map(([uuid, value]) => {
            const stored = storedDates.value[uuid];
            return [uuid, stored?.formValue === value ? stored.iso : value];
        }),
    );
const dirty = computed(
    () => JSON.stringify(metadataValues.value) !== initialValues.value,
);
watch(
    () => properties.mission,
    (newMission) => {
        if (newMission) {
            metadataValues.value = {};
            storedDates.value = {};

            for (const metadata of newMission.metadata) {
                const value = metadata.value as
                    string | Date | number | boolean | null | undefined;
                const formValue = toMetadataFormValue(
                    metadata.type.datatype,
                    value,
                );
                metadataValues.value[metadata.type.uuid] = formValue;
                if (
                    metadata.type.datatype === DataType.DATE &&
                    value instanceof Date &&
                    !Number.isNaN(value.getTime())
                ) {
                    storedDates.value[metadata.type.uuid] = {
                        formValue,
                        iso: value.toISOString(),
                    };
                }
            }
            initialValues.value = JSON.stringify(metadataValues.value);
        }
    },
    { immediate: true },
);

const { mutate: mutateMissionMetadata, isPending } = useMutation({
    mutationFn: () => {
        return updateMissionMetadata(
            properties.mission?.uuid ?? '',
            withStoredDates(metadataValues.value),
        );
    },
    onSuccess: async () => {
        Notify.create({
            message: 'Metadata updated',
            color: 'positive',
            position: 'bottom',
        });
        await queryClient.invalidateQueries({
            queryKey: ['mission', properties.mission?.uuid],
        });
        await queryClient.invalidateQueries({
            queryKey: ['missions'],
        });
        onDialogOK();
    },
    onError: (error: unknown) => {
        const fieldErrors = getFieldErrors(error);
        if (fieldErrors) {
            // shown on the metadata fields they belong to
            serverErrors.value = fieldErrors;
            return;
        }
        errorMessage.value = getDialogErrorMessage(error);
    },
});

const saveMetadata = async (): Promise<void> => {
    if (isPending.value) return;
    if (!(await formReference.value?.validate(true))) return;
    errorMessage.value = '';
    mutateMissionMetadata();
};

const updateMetadataValues = (update: Record<string, string>): void => {
    metadataValues.value = update;
};
</script>
<style scoped></style>
