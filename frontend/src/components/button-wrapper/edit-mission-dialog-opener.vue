<template>
    <div
        v-if="canModify"
        class="cursor-pointer"
        style="height: 100%"
        @click="editMission"
    >
        <slot />
    </div>
</template>

<script setup lang="ts">
import type { FlatMissionDto } from '@kleinkram/api-dto/types/mission/mission.dto';
import { useQuasar } from 'quasar';
import EditMissionDialog from 'src/dialogs/modify-mission-dialog.vue';
import { canModifyMission, usePermissionsQuery } from 'src/hooks/query-hooks';
import { computed } from 'vue';

const $q = useQuasar();
const { mission } = defineProps<{
    mission: FlatMissionDto;
}>();
const { data: permissions } = usePermissionsQuery();
const canModify = computed(() => {
    return canModifyMission(
        mission.uuid,
        mission.project.uuid,
        permissions.value,
    );
});

const editMission = (): void => {
    if (!canModify.value) return;
    $q.dialog({
        component: EditMissionDialog,
        componentProps: {
            mission: mission,
        },
    });
};
</script>
