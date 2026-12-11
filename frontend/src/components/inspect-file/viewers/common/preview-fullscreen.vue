<template>
    <div
        ref="root"
        class="preview-fullscreen"
        :class="{ 'preview-fullscreen--active': isFullscreen }"
    >
        <div class="preview-fullscreen__bar">
            <div class="preview-fullscreen__title">
                <slot name="title" />
            </div>
            <fullscreen-button
                :active="isFullscreen"
                @toggle="toggleFullscreen"
            />
        </div>
        <slot />
    </div>
</template>

<script setup lang="ts">
/**
 * A file preview with a button that shows it on the whole screen; topic
 * previews get the same button from MessageViewer.
 */
import { ref } from 'vue';
import FullscreenButton from './fullscreen-button.vue';
import { usePreviewFullscreen } from './use-preview-fullscreen';

const root = ref<HTMLElement | null>(null);
const { isFullscreen, toggleFullscreen } = usePreviewFullscreen(root);
</script>

<style scoped>
.preview-fullscreen__bar {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 8px;
}

.preview-fullscreen__title {
    flex: 1 1 auto;
    min-width: 0;
}
</style>
