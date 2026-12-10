<template>
    <menu-item
        v-if="label"
        :icon="isMarked ? 'sym_o_bookmark_remove' : 'sym_o_bookmark'"
        :label="label"
        @click="toggle"
    />
</template>

<script setup lang="ts">
import type { FileDto } from '@kleinkram/api-dto/types/file/file.dto';
import { FileState } from '@kleinkram/shared';
import MenuItem from 'components/common/menu-item.vue';
import { useMarkReadme } from 'src/composables/use-mark-readme';
import { README_FILE_TYPES } from 'src/composables/use-mission-readme';
import { computed } from 'vue';

const properties = defineProps<{
    file: FileDto;
    /** The file the mission shows as its README, marked or not. */
    readmeUuid: string | undefined;
    /** The file marked as the README; null if README.md is used. */
    markedUuid: string | null | undefined;
}>();

const markReadme = useMarkReadme();

const isMarked = computed(() => properties.file.uuid === properties.markedUuid);

const label = computed(() => {
    if (isMarked.value) return 'Stop showing as README';
    const { file } = properties;
    if (
        file.uuid === properties.readmeUuid ||
        file.state !== FileState.OK ||
        !README_FILE_TYPES.includes(file.type)
    ) {
        return '';
    }
    return 'Show as README';
});

async function toggle(): Promise<void> {
    const { file } = properties;
    await markReadme(
        file.mission.uuid,
        isMarked.value ? null : file.uuid,
        file.filename,
    );
}
</script>
