<template>
    <ReadmePanel
        :readme="readme"
        :is-loading="isPending"
        :has-error="hasError"
        :error="error"
        :is-retrying="isRetrying"
        :retry="retry"
        :can-edit="canEdit"
        :save-readme="save"
        :load-latest="loadLatest"
        @editing="forwardEditing"
    />
</template>

<script setup lang="ts">
import { useQueryClient } from '@tanstack/vue-query';
import ReadmePanel from 'components/readme/readme-panel.vue';
import {
    projectReadmeKey,
    useProjectReadme,
} from 'src/composables/use-project-readme';
import { updateProjectReadme } from 'src/services/mutations/project';
import { Readme, ReadmeVersion } from 'src/types/readme';
import { toRef } from 'vue';

const properties = defineProps<{
    projectUuid: string | undefined;
    canEdit: boolean;
}>();

const emit = defineEmits<{
    editing: [editing: boolean];
}>();

function forwardEditing(value: boolean): void {
    emit('editing', value);
}

const queryClient = useQueryClient();
const { readme, isPending, hasError, error, isRetrying, retry, refetch } =
    useProjectReadme(toRef(properties, 'projectUuid'));

async function save(
    content: string,
    baseVersion: ReadmeVersion | undefined,
): Promise<void> {
    const saved = await updateProjectReadme(
        properties.projectUuid ?? '',
        content,
        Number(baseVersion ?? 0),
    );
    queryClient.setQueryData(projectReadmeKey(properties.projectUuid), saved);
}

const loadLatest = (): Promise<Readme | undefined> => refetch();
</script>
