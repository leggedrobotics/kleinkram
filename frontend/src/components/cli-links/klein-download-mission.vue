<template>
    <div class="klein-download-mission">
        <div class="klein-download-mission__label">Download with the CLI</div>
        <copy-command :command="command" />
    </div>
</template>

<script setup lang="ts">
import type { FlatMissionDto } from '@kleinkram/api-dto/types/mission/mission.dto';
import CopyCommand from 'components/common/copy-command.vue';
import { computed } from 'vue';

const { mission } = defineProps<{
    mission: FlatMissionDto;
}>();

const command = computed(() => `klein download --dest=. -m ${mission.uuid}`);
</script>

<style scoped>
.klein-download-mission {
    display: flex;
    flex-direction: column;
    gap: 6px;
    width: 320px;
    max-width: 100%;
    padding: 12px 16px;
}

.klein-download-mission__label {
    color: #525252;
    font-size: 12px;
}
</style>
