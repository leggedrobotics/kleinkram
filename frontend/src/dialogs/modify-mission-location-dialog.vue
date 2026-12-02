<template>
    <base-dialog
        ref="dialogRef"
        :error="shownError"
        :busy="moving"
        :submit-disabled="alreadyThere || blocked || moving"
        @update:error="setError"
        @submit="onOk"
    >
        <template #title>Move Mission</template>
        <template #subtitle>{{ mission?.name }}</template>

        <template #content>
            <q-form ref="formReference" greedy @submit.prevent>
                <ScopeSelector
                    v-model:project-uuid="selectedProjectUuid"
                    :show-mission="false"
                    :required="true"
                />
            </q-form>

            <section
                v-if="plan && targetProject && plan.rows.length > 0"
                class="q-mt-md"
                aria-labelledby="move-metadata-title"
            >
                <div id="move-metadata-title" class="move-metadata__title">
                    Metadata
                </div>
                <q-markup-table
                    flat
                    dense
                    separator="horizontal"
                    class="move-metadata__table table-white"
                    aria-labelledby="move-metadata-title"
                >
                    <thead>
                        <tr>
                            <th class="text-left">Field</th>
                            <th class="text-left">Value</th>
                            <th class="text-left">Type</th>
                            <th class="text-left">
                                In {{ targetProject.name }}
                            </th>
                        </tr>
                    </thead>
                    <tbody>
                        <tr v-for="row in plan.rows" :key="row.name">
                            <td>{{ row.name }}</td>
                            <td
                                class="move-metadata__value ellipsis"
                                :class="{
                                    'text-grey-7': row.value === undefined,
                                }"
                            >
                                {{ formatMoveValue(row.value) }}
                            </td>
                            <td class="move-metadata__type">
                                {{ row.datatype }}
                            </td>
                            <td
                                :class="
                                    row.result === 'clash'
                                        ? 'text-negative'
                                        : 'text-grey-8'
                                "
                            >
                                {{ resultLabel(row) }}
                            </td>
                        </tr>
                    </tbody>
                </q-markup-table>
            </section>
        </template>

        <template #actions>
            <span class="disabled-reason">
                <q-btn
                    flat
                    no-caps
                    label="Move Mission"
                    class="bg-button-primary"
                    :disable="alreadyThere || blocked"
                    :loading="moving"
                    @click="onOk"
                />
                <q-tooltip v-if="alreadyThere"
                    >Already in this project</q-tooltip
                >
                <q-tooltip v-else-if="blocked"
                    >A metadata field has another type in the target
                    project</q-tooltip
                >
            </span>
        </template>
    </base-dialog>
</template>

<script setup lang="ts">
import type { MissionWithFilesDto } from '@kleinkram/api-dto/types/mission/mission-with-files.dto';
import type { ProjectWithRequiredMetadataTypesDto } from '@kleinkram/api-dto/types/project/project-with-required-metadata-types.dto';
import { useQueryClient } from '@tanstack/vue-query';
import ScopeSelector from 'components/common/scope-selector.vue';
import { Notify, QForm, useDialogPluginComponent } from 'quasar';
import { useScopeSelection } from 'src/composables/use-scope-selection';
import BaseDialog from 'src/dialogs/base-dialog.vue';
import { getDialogErrorMessage } from 'src/services/error-handling';
import {
    formatMoveValue,
    type MoveMetadataPlan,
    type MoveMetadataRow,
    planMetadataMove,
} from 'src/services/mission-move-metadata';
import { moveMission } from 'src/services/mutations/mission';
import { getMission } from 'src/services/queries/mission';
import { getProject } from 'src/services/queries/project';
import { computed, onMounted, ref, watch } from 'vue';

const { dialogRef, onDialogOK } = useDialogPluginComponent();

const properties = defineProps<{
    mission?: MissionWithFilesDto;
}>();

const queryClient = useQueryClient();

const selectedProjectUuid = ref<string | undefined>(
    properties.mission?.project.uuid,
);

const { selectedProject } = useScopeSelection(selectedProjectUuid);

const moving = ref(false);
const errorMessage = ref('');
const alreadyThere = computed(
    () => selectedProjectUuid.value === properties.mission?.project.uuid,
);
const formReference = ref<QForm>();

/*
 * The mission with its values and the target project with its fields,
 * fetched fresh: a cached copy can be up to a minute old, and a field
 * deleted or renamed since then would show a wrong preview and could block
 * a move the server accepts. the query also updates the shared cache.
 */
const missionWithMetadata = ref<MissionWithFilesDto>();
const targetProject = ref<ProjectWithRequiredMetadataTypesDto>();
const targetProjectUuid = computed(() =>
    alreadyThere.value ? undefined : selectedProjectUuid.value,
);

onMounted(async () => {
    const uuid = properties.mission?.uuid;
    if (uuid === undefined) return;
    try {
        missionWithMetadata.value = await queryClient.query({
            queryKey: ['mission', uuid],
            queryFn: () => getMission(uuid),
            staleTime: 0,
        });
    } catch {
        // no preview; the server still checks the move
    }
});

watch(
    targetProjectUuid,
    async (uuid) => {
        targetProject.value = undefined;
        if (uuid === undefined) return;
        try {
            const project = await queryClient.query({
                queryKey: ['project', uuid],
                queryFn: () => getProject(uuid),
                staleTime: 0,
            });
            // another project may have been picked meanwhile
            if (targetProjectUuid.value === uuid) targetProject.value = project;
        } catch {
            // no preview; the server still checks the move
        }
    },
    { immediate: true },
);

/** what happens to each value, worked out as the server will do it */
const plan = computed<MoveMetadataPlan | undefined>(() => {
    const target = targetProject.value;
    const mission = missionWithMetadata.value;
    return target && mission && target.uuid === targetProjectUuid.value
        ? planMetadataMove(mission.metadata, target.metadataTypes)
        : undefined;
});
const blocked = computed(() => plan.value?.blocked ?? false);

const resultLabel = (row: MoveMetadataRow): string => {
    switch (row.result) {
        case 'exists': {
            return 'exists';
        }
        case 'added': {
            return 'added as optional';
        }
        case 'required': {
            return 'required, no value';
        }
        case 'clash': {
            return `is ${String(row.targetDatatype)} there`;
        }
    }
};

const setError = (message: string): void => {
    errorMessage.value = message;
};

/** a type clash is shown in the dialog's error strip, like a server error */
const shownError = computed(() => {
    if (errorMessage.value !== '') return errorMessage.value;
    const clash = plan.value?.rows.find((row) => row.result === 'clash');
    return clash && targetProject.value
        ? `${clash.name} has another type in ${targetProject.value.name}. ` +
              'Rename or delete one of them first.'
        : '';
});

async function onOk(): Promise<void> {
    if (
        !properties.mission ||
        alreadyThere.value ||
        blocked.value ||
        moving.value
    ) {
        return;
    }
    if (!(await formReference.value?.validate(true))) return;
    if (!selectedProjectUuid.value || !selectedProject.value) return;

    const targetProjectUuid = selectedProjectUuid.value;
    moving.value = true;
    errorMessage.value = '';
    try {
        await moveMission(properties.mission.uuid, targetProjectUuid);
    } catch (error: unknown) {
        errorMessage.value = getDialogErrorMessage(error);
        return;
    } finally {
        moving.value = false;
    }

    Notify.create({
        message: `Mission ${properties.mission.name} moved to project ${selectedProject.value.name}`,
        color: 'positive',
        timeout: 4000,
        position: 'bottom',
    });
    onDialogOK(targetProjectUuid);

    // refresh the mission and project lists
    await queryClient.invalidateQueries({
        predicate: (query) =>
            query.queryKey[0] === 'missions' ||
            query.queryKey[0] === 'projects',
    });
}
</script>

<style scoped>
.move-metadata__title {
    font-weight: 500;
    margin-bottom: 6px;
}

.move-metadata__table {
    border: 1px solid #e0e0e0;
}

.move-metadata__value {
    max-width: 160px;
}

.move-metadata__type {
    color: #6f6f6f;
    font-family: monospace;
    font-size: 11px;
}
</style>
