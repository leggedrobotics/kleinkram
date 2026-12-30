<template>
    <div v-if="hasPermission" class="cursor-pointer" @click="deleteMission">
        <slot />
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

// Deleting a mission needs DELETE rights (CanDeleteMissions in the backend).
const hasPermission = computed(() =>
    canDeleteMission(mission.uuid, mission.project.uuid, permissions.value),
);

const deleteMission = (): void => {
    if (!hasPermission.value) return;
    $q.dialog({
        component: DeleteMissionDialog,
        componentProps: {
            missions: [mission],
        },
    });
};
</script>
