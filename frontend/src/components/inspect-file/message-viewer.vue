<template>
    <div
        ref="root"
        class="message-viewer q-pa-sm rounded-borders"
        :class="{ 'preview-fullscreen--active': isFullscreen }"
    >
        <div
            class="row justify-between items-center q-mb-sm message-viewer__header"
        >
            <div
                class="text-subtitle2 text-grey-8 flex items-center message-viewer__title"
            >
                {{ topicName }}
                <q-badge color="grey-4" text-color="black" class="q-ml-sm">
                    {{ messageType }}
                </q-badge>
            </div>

            <div class="row items-center q-gutter-x-sm message-viewer__badges">
                <q-badge
                    v-if="(sampleStride ?? 1) > 1"
                    color="grey-3"
                    text-color="grey-9"
                    class="cursor-help"
                >
                    <q-icon name="sym_o_filter_alt" size="xs" class="q-mr-xs" />
                    Sampled: every {{ sampleStride }}th message
                    <q-tooltip>
                        This topic has {{ totalCount }} messages after sampling.
                        Only every {{ sampleStride }}th message is loaded to
                        keep the preview responsive.
                    </q-tooltip>
                </q-badge>
                <fullscreen-button
                    :active="isFullscreen"
                    @toggle="toggleFullscreen"
                />
            </div>
        </div>

        <div
            v-if="error"
            class="text-negative q-pa-md bg-red-1 rounded-borders"
        >
            <q-icon name="sym_o_error" /> Failed to load: {{ error }}
        </div>

        <!-- Viewers that draw their own loading layout get the label -->
        <component
            :is="activeComponent"
            v-else-if="isLoading && !hasData && ownsLoadingState"
            :messages="[]"
            :topic-name="topicName"
            :total-count="totalCount"
            :loading="loadingProgress"
        />

        <div
            v-else-if="isLoading && !hasData"
            class="column flex-center q-pa-lg text-grey-7 bg-white rounded-borders"
            style="min-height: 200px"
        >
            <q-spinner size="2em" color="grey-8" :thickness="3" />
            <div class="text-body2 q-mt-md">{{ loadingProgress.label }}</div>
            <q-linear-progress
                v-if="loadingProgress.fraction !== null"
                :value="loadingProgress.fraction"
                color="grey-9"
                track-color="grey-3"
                rounded
                class="q-mt-sm"
                style="width: 160px; height: 3px"
            />
        </div>

        <div v-else-if="undecoded" class="bg-white rounded-borders q-pa-md">
            <div
                class="row no-wrap items-start q-gutter-x-sm q-pa-sm rounded-borders bg-amber-1 text-amber-10"
            >
                <q-icon name="sym_o_warning" size="sm" />
                <div>
                    <div>No definition for {{ messageType }} in this file</div>
                    <div class="text-caption">
                        Showing the raw bytes ·
                        {{ formatSize(undecoded.length, 1000, 1) }} per message
                    </div>
                </div>
            </div>
            <pre class="q-mt-sm q-mb-none text-grey-8 raw-bytes">{{
                hexDump(undecoded)
            }}</pre>
        </div>

        <div v-else-if="hasData || isLoading" class="relative-position">
            <q-linear-progress
                v-if="isLoading"
                indeterminate
                color="primary"
                class="absolute-top"
                style="z-index: 1; height: 2px"
            />
            <div
                v-if="renderError"
                class="q-pa-md bg-orange-1 text-orange-10 rounded-borders q-mb-sm row items-center q-gutter-x-sm"
            >
                <q-icon name="sym_o_warning" size="sm" />
                <div class="col">
                    <div class="text-weight-medium">
                        The {{ messageType }} preview failed to render. Showing
                        the raw messages instead.
                    </div>
                    <div class="text-caption ellipsis">{{ renderError }}</div>
                </div>
                <q-btn
                    flat
                    dense
                    no-caps
                    label="Retry"
                    color="orange-10"
                    @click="retryRender"
                />
            </div>
            <component
                :is="renderError ? fallbackComponent : activeComponent"
                :key="renderAttempt"
                :messages="messages"
                :topic-name="topicName"
                :total-count="totalCount"
                :is-loading="isLoading"
                :sample-stride="sampleStride ?? 1"
                :can-refine="canRefine ?? false"
                :topic-message-count="topicMessageCount ?? 0"
                :timeline="timeline ?? fallbackTimeline"
                @load-required="loadRequired"
                @load-more="loadMore"
                @load-range="loadRange"
                @load-window="loadWindow"
                @pause-preview="emitPausePreview"
            />
        </div>

        <div
            v-else
            class="text-italic text-grey q-pa-md text-center cursor-pointer"
            @click="loadRequired"
        >
            <q-btn
                label="Load messages"
                icon="sym_o_download"
                flat
                dense
                color="primary"
            />
        </div>
    </div>
</template>

<script setup lang="ts">
import type {
    OpenProgressState,
    RangeRequest,
} from 'src/composables/use-rosmsg-preview';
import { formatSize } from 'src/services/general-formatting';
import { computed, onErrorCaptured, ref, watch } from 'vue';
import {
    detectPreviewType,
    getViewerComponent,
    PreviewType,
} from '../../services/message-factory';
import FullscreenButton from './viewers/common/fullscreen-button.vue';
import { usePreviewFullscreen } from './viewers/common/use-preview-fullscreen';
import type { LoadingProgress } from './viewers/loading-progress';
import type { TopicTimeline } from './viewers/timeline/topic-timeline';

const properties = defineProps<{
    topicName: string;
    messageType: string;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    messages: any[];
    totalCount: number;
    isLoading: boolean;
    error: string | null;
    protocol?: string;
    topicSize?: number;
    /** Only every n-th message was loaded (1 = all messages) */
    sampleStride?: number;
    /** Whether a sampled topic can be refined with more messages */
    canRefine?: boolean;
    /** Messages of the topic in the recording, loaded or not */
    topicMessageCount?: number;
    /** Download progress while a file that is read whole opens. */
    openProgress?: OpenProgressState | null;
    /** What the preview knows about the whole topic before loading it. */
    timeline?: TopicTimeline | undefined;
}>();

const emit = defineEmits([
    'load-more',
    'load-range',
    'load-required',
    'pause-preview',
    'load-window',
]);

const root = ref<HTMLElement | null>(null);
const { isFullscreen, toggleFullscreen } = usePreviewFullscreen(root);

const hasData = computed(
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    () => properties.messages && properties.messages.length > 0,
);

// --- Type Detection ---
const currentPreviewType = computed(() => {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unnecessary-condition
    const sample = properties.messages?.[0]?.data;
    return detectPreviewType(properties.messageType, sample);
});

const activeComponent = computed(() => {
    return getViewerComponent(currentPreviewType.value);
});

/** Viewers that show their own layout while the first message loads. */
const VIEWERS_WITH_LOADING_STATE = new Set<PreviewType>([PreviewType.GRID_MAP]);
const ownsLoadingState = computed(() =>
    VIEWERS_WITH_LOADING_STATE.has(currentPreviewType.value),
);

const loadingProgress = computed<LoadingProgress>(() => {
    const progress = properties.openProgress;
    if (progress && progress.total > 0 && progress.loaded < progress.total) {
        return {
            label: `Reading file · ${formatSize(progress.loaded, 1000, 1)} of ${formatSize(progress.total, 1000, 1)}`,
            fraction: progress.loaded / progress.total,
        };
    }
    return { label: 'Loading messages', fraction: null };
});

/** A message the file has no definition for stays a byte array. */
const undecoded = computed<Uint8Array | null>(() => {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
    const sample = properties.messages[0]?.data;
    return sample instanceof Uint8Array ? sample : null;
});

const HEX_DUMP_BYTES = 256;

function hexDump(bytes: Uint8Array): string {
    const lines: string[] = [];
    const shown = bytes.subarray(0, HEX_DUMP_BYTES);
    for (let offset = 0; offset < shown.length; offset += 16) {
        const row = shown.subarray(offset, offset + 16);
        const hex = [...row]
            .map((byte) => byte.toString(16).padStart(2, '0'))
            .join(' ');
        const text = [...row]
            .map((byte) =>
                byte >= 0x20 && byte < 0x7f ? String.fromCodePoint(byte) : '.',
            )
            .join('');
        lines.push(
            `${offset.toString(16).padStart(4, '0')}  ${hex.padEnd(47)}  ${text}`,
        );
    }
    if (bytes.length > HEX_DUMP_BYTES) {
        lines.push(`… ${String(bytes.length - HEX_DUMP_BYTES)} more bytes`);
    }
    return lines.join('\n');
}
const fallbackComponent = getViewerComponent(PreviewType.JSON);

// --- Error Boundary ---
// A viewer that throws while rendering must not take down the whole page.
const renderError = ref<string | null>(null);
const renderAttempt = ref(0);

onErrorCaptured((error) => {
    console.error(`Preview of ${properties.topicName} failed`, error);
    renderError.value = error instanceof Error ? error.message : String(error);
    return false;
});

const retryRender = (): void => {
    renderError.value = null;
    renderAttempt.value++;
};

watch(
    () => properties.topicName,
    () => {
        renderError.value = null;
    },
);

const loadRequired = (): void => {
    emit('load-required');
};

const loadMore = (): void => {
    emit('load-more');
};

const loadRange = (request: RangeRequest): void => {
    emit('load-range', request);
};

/** A topic known only by its size: read front to back. */
const fallbackTimeline = computed<TopicTimeline>(() => ({
    total: properties.topicMessageCount ?? properties.totalCount,
    covered: [],
    gaps: [],
}));

const loadWindow = (
    from: bigint,
    until: bigint,
    playhead: bigint,
    onFailed: () => void,
): void => {
    emit('load-window', from, until, playhead, onFailed);
};

const emitPausePreview = (): void => {
    emit('pause-preview');
};
</script>

<style scoped>
.message-viewer {
    min-width: 0;
}

.raw-bytes {
    font-family: monospace;
    font-size: 11px;
    overflow-x: auto;
}

@media (max-width: 599px) {
    /* Topic name, type badge and sampling badge wrap onto their own
       lines instead of pushing each other out of the viewport */
    .message-viewer__header {
        flex-wrap: wrap;
        row-gap: 4px;
    }

    .message-viewer__title {
        flex-wrap: wrap;
        min-width: 0;
        overflow-wrap: anywhere;
    }

    .message-viewer__badges {
        flex-wrap: wrap;
        row-gap: 4px;
    }

    .message-viewer {
        padding: 4px;
    }
}
</style>
