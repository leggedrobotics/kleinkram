<template>
    <div class="q-shrink row no-wrap items-center" style="gap: 8px">
        <q-btn
            v-if="metadataFieldCount > 0"
            unelevated
            no-caps
            dense
            class="bg-grey-2 text-grey-9 q-px-sm"
            style="
                font-size: 12px;
                font-weight: 500;
                border-radius: 4px;
                min-height: 24px;
                padding-top: 2px;
                padding-bottom: 2px;
            "
            @click="openMetadata"
        >
            <span class="text-center col items-center justify-center row">
                <q-icon name="sym_o_sell" size="14px" class="q-mr-xs" />
                <span>
                    {{ mission.metadata.length }} of
                    {{ metadataFieldCount }} metadata fields
                </span>
            </span>
        </q-btn>
        <my-access-chip
            :project-uuid="mission.project.uuid"
            :mission-uuid="mission.uuid"
        />
    </div>
</template>

<script setup lang="ts">
import type { FlatMissionDto } from '@kleinkram/api-dto/types/mission/mission.dto';
import MyAccessChip from 'components/my-access/my-access-chip.vue';

/** The chips next to a mission's name: its metadata and the viewer's access */
defineProps<{
    mission: FlatMissionDto;
    /** Fields defined by the project; without any there is nothing to show */
    metadataFieldCount: number;
}>();

const emit = defineEmits<(event: 'open-metadata') => void>();

function openMetadata(): void {
    emit('open-metadata');
}
</script>
