<template>
    <div style="width: 100%">
        <div class="button-border">
            <div class="q-ml-sm row items-center no-wrap">
                <div
                    class="text-truncate"
                    style="
                        flex: 1 1 auto;
                        white-space: nowrap;
                        overflow: hidden;
                        text-overflow: ellipsis;
                        font-size: smaller;
                        color: white;
                    "
                >
                    klein download
                    <span style="opacity: 0.8">
                        --dest=. {{ fileArguments }}
                    </span>
                </div>
                <q-btn
                    aria-label="Copy command"
                    icon="sym_o_content_copy"
                    flat
                    style="padding: 3px; color: white; rotate: 180deg"
                    @click.stop="copyCommandAction"
                />
            </div>
        </div>
    </div>
</template>

<script setup lang="ts">
import { kleinDownloadCommand } from 'src/services/download-files';
import { computed } from 'vue';

import type { FileWithTopicDto } from '@kleinkram/api-dto/types/file/file.dto';

const { files } = defineProps<{
    files: FileWithTopicDto[];
}>();

const fileArguments = computed(() => {
    return files.map((file) => file.uuid).join(' ');
});

const copyCommandAction = async (): Promise<void> => {
    await navigator.clipboard.writeText(kleinDownloadCommand(files));
};
</script>
