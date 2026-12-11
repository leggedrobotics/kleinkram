<template>
    <copy-command :command="kleinDownloadCommand(files)" inverse />
</template>

<script setup lang="ts">
import type { FileWithTopicDto } from '@kleinkram/api-dto/types/file/file.dto';
import CopyCommand from 'components/common/copy-command.vue';
import { kleinDownloadCommand } from 'src/services/download-files';

const { files } = defineProps<{
    files: FileWithTopicDto[];
}>();
</script>
