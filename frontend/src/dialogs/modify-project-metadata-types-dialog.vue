<template>
    <base-dialog
        ref="dialogRef"
        v-model:error="errorMessage"
        :busy="isPending"
        size="lg"
        :dirty="dirty"
    >
        <template #title>Metadata Fields</template>

        <template #content>
            <ConfigureMetadata
                v-if="project"
                v-model:fields="fields"
                :project-uuid="projectUUID"
                :saved-uuids="saved.map((type) => type.uuid)"
            />
        </template>

        <template #actions>
            <q-btn
                flat
                no-caps
                label="Save Changes"
                class="bg-button-primary"
                :loading="isPending"
                :disable="!valid"
                @click="saveAction"
            />
        </template>
    </base-dialog>
</template>

<script setup lang="ts">
import type { MetadataTypeDto } from '@kleinkram/api-dto/types/metadata/metadata.dto';
import { useMutation, useQueryClient } from '@tanstack/vue-query';
import ConfigureMetadata from 'components/configure-metadata.vue';
import { Notify, useDialogPluginComponent } from 'quasar';
import BaseDialog from 'src/dialogs/base-dialog.vue';
import { useProjectQuery } from 'src/hooks/query-hooks';
import { getDialogErrorMessage } from 'src/services/error-handling';
import {
    draftOf,
    MetadataFieldDraft,
    saveProjectMetadataFields,
} from 'src/services/mutations/metadata';
import { computed, ref, watch } from 'vue';

const { dialogRef, onDialogOK } = useDialogPluginComponent();

const { projectUUID } = defineProps<{ projectUUID: string }>();

const queryClient = useQueryClient();

const { data: project } = useProjectQuery(projectUUID);
const saved = computed<MetadataTypeDto[]>(
    () => project.value?.metadataTypes ?? [],
);
const fields = ref<MetadataFieldDraft[]>([]);
const errorMessage = ref('');

watch(
    saved,
    (types) => {
        fields.value = types.map((type) => draftOf(type));
    },
    { immediate: true },
);

const dirty = computed(
    () =>
        JSON.stringify(fields.value) !==
        JSON.stringify(saved.value.map((type) => draftOf(type))),
);

const valid = computed(() => {
    const names = fields.value.map((f) => f.name.trim().toLowerCase());
    return !names.includes('') && new Set(names).size === names.length;
});

const { mutate, isPending } = useMutation({
    mutationFn: () =>
        saveProjectMetadataFields(
            projectUUID,
            saved.value,
            fields.value.map((f) => ({ ...f, name: f.name.trim() })),
        ),
    onSuccess() {
        Notify.create({
            message: 'Metadata fields saved',
            color: 'positive',
            position: 'bottom',
        });
        onDialogOK();
    },
    onError(error) {
        errorMessage.value = getDialogErrorMessage(error);
    },
    async onSettled() {
        // part of a save may have gone through
        await queryClient.invalidateQueries({
            predicate: (query) =>
                (query.queryKey[0] === 'project' &&
                    query.queryKey[1] === projectUUID) ||
                query.queryKey[0] === 'metadataTypes',
        });
    },
});

const saveAction = (): void => {
    if (isPending.value || !valid.value) return;
    errorMessage.value = '';
    mutate();
};
</script>
<style scoped></style>
