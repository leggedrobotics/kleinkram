<template>
    <base-dialog
        ref="dialogRef"
        v-model:error="errorMessage"
        :busy="moving"
        :submit-disabled="alreadyThere || blocked || moving"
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
                v-if="plan && targetProject"
                class="move-metadata q-mt-md"
                aria-label="Metadata after the move"
            >
                <div class="text-subtitle2">Metadata</div>
                <div
                    v-if="
                        plan.rows.every((row) => row.kind === 'match') &&
                        plan.missingRequired.length === 0
                    "
                    class="text-caption text-positive q-mt-xs"
                >
                    <q-icon name="sym_o_check" />
                    {{
                        plan.rows.length === 0
                            ? 'No metadata to move'
                            : `All ${plan.rows.length} values fit the fields of ${targetProject.name}`
                    }}
                </div>
                <ul v-else class="move-metadata__rows">
                    <li
                        v-for="row in plan.rows"
                        :key="row.name"
                        :class="{ 'text-negative': row.kind === 'clash' }"
                    >
                        <template v-if="row.kind === 'match'">
                            <q-icon name="sym_o_check" class="text-positive" />
                            {{ row.name }}
                            <template v-if="row.targetName !== row.name">
                                → {{ row.targetName }}
                            </template>
                        </template>
                        <template v-else-if="row.kind === 'create'">
                            <q-icon
                                name="sym_o_add"
                                class="text-warning-dark"
                            />
                            {{ row.name }}: added to {{ targetProject.name }}
                            as an optional field
                            <q-badge
                                color="grey-3"
                                text-color="grey-9"
                                :label="row.datatype"
                            />
                        </template>
                        <template v-else>
                            <q-icon name="sym_o_close" />
                            {{ row.name }} is {{ row.datatype }} here but
                            {{ row.targetDatatype }} in
                            {{ targetProject.name }}. Rename or delete one of
                            them first.
                        </template>
                    </li>
                    <li
                        v-for="name in plan.missingRequired"
                        :key="`required-${name}`"
                    >
                        <q-icon
                            name="sym_o_warning"
                            class="text-warning-dark"
                        />
                        {{ name }} is required in {{ targetProject.name }} and
                        has no value
                    </li>
                </ul>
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
import { useQueryClient } from '@tanstack/vue-query';
import ScopeSelector from 'components/common/scope-selector.vue';
import { Notify, QForm, useDialogPluginComponent } from 'quasar';
import { useScopeSelection } from 'src/composables/use-scope-selection';
import BaseDialog from 'src/dialogs/base-dialog.vue';
import { useMission, useProjectQuery } from 'src/hooks/query-hooks';
import { getDialogErrorMessage } from 'src/services/error-handling';
import {
    type MoveMetadataPlan,
    planMetadataMove,
} from 'src/services/mission-move-metadata';
import { moveMission } from 'src/services/mutations/mission';
import { computed, ref } from 'vue';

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

// the mission with its values and the target project with its fields
const { data: missionWithMetadata } = useMission(
    computed(() => properties.mission?.uuid),
);
const targetProjectUuid = computed(() =>
    alreadyThere.value ? undefined : selectedProjectUuid.value,
);
const { data: targetProject } = useProjectQuery(targetProjectUuid);

/** what happens to each value, worked out as the server will do it */
const plan = computed<MoveMetadataPlan | undefined>(() => {
    const target = targetProject.value;
    const mission = missionWithMetadata.value;
    return target && mission && target.uuid === targetProjectUuid.value
        ? planMetadataMove(mission.metadata, target.metadataTypes)
        : undefined;
});
const blocked = computed(() => plan.value?.blocked ?? false);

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
.move-metadata__rows {
    list-style: none;
    margin: 4px 0 0;
    padding: 0;
    font-size: 12px;
}

.move-metadata__rows li {
    padding: 4px 0;
    border-top: 1px solid #e0e0e0;
}

.text-warning-dark {
    color: #9a6700;
}
</style>
