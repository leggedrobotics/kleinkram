<template>
    <span class="attachment-name">
        <q-icon
            :name="icon.name"
            :color="icon.color"
            size="18px"
            class="q-mr-sm"
        />
        <span class="text-grey-6">{{ folder }}</span>{{ base }}
    </span>
</template>

<script setup lang="ts">
import { baseNameOf, folderOf, iconOf } from 'src/services/attachment-fields';
import type { RecordingAttachment } from 'src/services/decoding-strategies/recording-insights';
import { computed } from 'vue';

/**
 * An attachment's name with its type icon and its folder muted. The prefix
 * every attachment shares is left out; the summary above the table names it.
 */
const props = defineProps<{
    attachment: RecordingAttachment;
    prefix: string;
}>();

const shown = computed(() =>
    props.prefix && props.attachment.name.startsWith(props.prefix)
        ? props.attachment.name.slice(props.prefix.length)
        : props.attachment.name,
);
const folder = computed(() => folderOf(shown.value));
const base = computed(() => baseNameOf(shown.value));
const icon = computed(() => iconOf(props.attachment));
</script>

<style scoped>
.attachment-name {
    white-space: nowrap;
}
</style>
