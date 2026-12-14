<template>
    <copy-command :command="command" inverse />
</template>

<script setup lang="ts">
import type { FlatMissionDto } from '@kleinkram/api-dto/types/mission/mission.dto';
import CopyCommand from 'components/common/copy-command.vue';
import { computed } from 'vue';

const { missions } = defineProps<{
    missions: FlatMissionDto[];
}>();

const command = computed(
    () =>
        `echo ${missions.map((mission) => mission.uuid).join(' ')} | xargs -n 1 klein download --dest=. -m`,
);
</script>
