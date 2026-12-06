<template>
    <div
        v-if="hasPermission"
        :class="hasFiles ? 'disabled cursor-not-allowed' : 'cursor-pointer'"
        @click="deleteMission"
    >
        <slot />
        <q-tooltip v-if="hasFiles">
            A mission with files cannot be deleted. Delete or move its files
            first.
        </q-tooltip>
    </div>
</template>

<script setup lang="ts">
import type { FlatMissionDto } from '@kleinkram/api-dto/types/mission/mission.dto';
import { useQuasar } from 'quasar';
import DeleteMissionDialog from 'src/dialogs/delete-mission-dialog.vue';
import { canDeleteMission, usePermissionsQuery } from 'src/hooks/query-hooks';
import { computed } from 'vue';

const $q = useQuasar();
const { mission } = defineProps<{
    mission: FlatMissionDto;
}>();
const { data: permissions } = usePermissionsQuery();

const hasFiles = computed(() => mission.filesCount > 0);

// Deleting a mission needs DELETE rights (CanDeleteMission in the backend).
const hasPermission = computed(() =>
    canDeleteMission(
        mission.uuid,
        mission.project.uuid,
        permissions.value,
    ),
);

const deleteMission = (): void => {
    if (!hasPermission.value || hasFiles.value) return;
    $q.dialog({
        component: DeleteMissionDialog,
        componentProps: {
            missionUuid: mission.uuid,
        },
    });
};
</script>
