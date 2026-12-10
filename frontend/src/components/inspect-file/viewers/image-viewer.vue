<template>
    <div class="image-viewer rounded-borders">
        <div class="image-viewer__bar row no-wrap items-center q-px-sm">
            <span v-if="naturalSize" class="text-grey-7">
                {{ naturalSize.width }} × {{ naturalSize.height }} px
            </span>
            <q-space />
            <q-btn-toggle
                v-model="fit"
                dense
                flat
                no-caps
                size="sm"
                toggle-color="primary"
                :options="[
                    { label: 'Fit', value: true },
                    { label: '100%', value: false },
                ]"
            />
        </div>
        <div
            class="image-viewer__frame"
            :class="{ 'image-viewer__frame--fit': fit }"
        >
            <img
                v-if="objectUrl && !failed"
                :src="objectUrl"
                :alt="alt"
                @load="onLoad"
                @error="onError"
            />
            <div v-else-if="failed" class="text-grey-7 q-pa-xl text-center">
                <q-icon name="sym_o_broken_image" size="2em" />
                <div>The image could not be loaded</div>
            </div>
            <q-spinner-dots v-else size="2em" class="q-ma-xl" color="grey-7" />
        </div>
    </div>
</template>

<script setup lang="ts">
import { fetchImageObjectUrl } from 'src/services/image-blob';
import { onBeforeUnmount, ref, watch } from 'vue';

const properties = defineProps<{
    /** Where the image is read from; undefined while it is being resolved. */
    url: string | undefined;
    /** The type the image is shown as; an SVG renders only as image/svg+xml. */
    mimeType: string;
    alt: string;
}>();

const fit = ref(true);
const failed = ref(false);
const naturalSize = ref<{ width: number; height: number }>();
const objectUrl = ref<string>();

function revoke(): void {
    if (objectUrl.value) URL.revokeObjectURL(objectUrl.value);
    objectUrl.value = undefined;
}

/** Cancels the read of the image shown before, or of any on unmount. */
let reading: AbortController | undefined;

watch(
    () => properties.url,
    async (url) => {
        reading?.abort();
        revoke();
        failed.value = false;
        naturalSize.value = undefined;
        if (!url) return;
        const controller = new AbortController();
        reading = controller;
        try {
            const loaded = await fetchImageObjectUrl(
                url,
                properties.mimeType,
                controller.signal,
            );
            if (controller.signal.aborted) {
                URL.revokeObjectURL(loaded);
                return;
            }
            objectUrl.value = loaded;
        } catch {
            if (!controller.signal.aborted) failed.value = true;
        }
    },
    { immediate: true },
);

onBeforeUnmount(() => {
    reading?.abort();
    revoke();
});

function onError(): void {
    failed.value = true;
}

function onLoad(event: Event): void {
    const image = event.target as HTMLImageElement;
    naturalSize.value = {
        width: image.naturalWidth,
        height: image.naturalHeight,
    };
}
</script>

<style scoped>
.image-viewer {
    border: 1px solid #e0e0e0;
    background: white;
    overflow: hidden;
}
.image-viewer__bar {
    min-height: 36px;
    border-bottom: 1px solid #e0e0e0;
    gap: 2px;
}
/* A checkerboard shows where an image is transparent. */
.image-viewer__frame {
    display: flex;
    justify-content: center;
    overflow: auto;
    max-height: min(80vh, 1100px);
    background-color: #f2f2f2;
    background-image:
        linear-gradient(45deg, #e6e6e6 25%, transparent 25%),
        linear-gradient(-45deg, #e6e6e6 25%, transparent 25%),
        linear-gradient(45deg, transparent 75%, #e6e6e6 75%),
        linear-gradient(-45deg, transparent 75%, #e6e6e6 75%);
    background-size: 16px 16px;
    background-position:
        0 0,
        0 8px,
        8px -8px,
        -8px 0;
}
.image-viewer__frame img {
    display: block;
    align-self: flex-start;
}
.image-viewer__frame--fit img {
    max-width: 100%;
    max-height: min(80vh, 1100px);
    object-fit: contain;
}
</style>
