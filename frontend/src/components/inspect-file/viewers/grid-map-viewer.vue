<template>
    <div class="grid-map-viewer bg-white rounded-borders q-pa-md">
        <div class="row q-col-gutter-lg">
            <div class="col-12 col-md-7">
                <div
                    class="row items-center justify-between no-wrap q-mb-sm grid-map-viewer__toolbar"
                >
                    <q-btn-toggle
                        v-if="layers.length > 0"
                        v-model="selectedLayer"
                        :options="layerOptions"
                        unelevated
                        no-caps
                        dense
                        padding="2px 12px"
                        toggle-color="dark"
                        class="grid-map-viewer__layers"
                    />
                    <q-skeleton
                        v-else
                        type="QBtn"
                        width="220px"
                        height="26px"
                    />
                </div>

                <div class="grid-map-viewer__map relative-position">
                    <PendingOverlay
                        :show="cursor.isPending.value && image !== null"
                        :failed="cursor.isUnavailable.value"
                        unit="Map"
                    />
                    <canvas
                        v-if="image"
                        ref="canvasReference"
                        class="grid-map-viewer__canvas"
                        :aria-label="`Layer ${selectedLayer}`"
                    ></canvas>
                    <div
                        v-else-if="loading"
                        class="column flex-center text-grey-8 text-body2"
                    >
                        <q-spinner size="2em" color="grey-8" :thickness="3" />
                        <div class="q-mt-md">{{ loading.label }}</div>
                        <q-linear-progress
                            v-if="loading.fraction !== null"
                            :value="loading.fraction"
                            color="grey-9"
                            track-color="grey-4"
                            rounded
                            class="q-mt-sm"
                            style="width: 160px; height: 3px"
                        />
                    </div>
                    <div v-else class="text-grey-7 text-body2">
                        No data in this layer
                    </div>
                </div>

                <div
                    v-if="image && image.min !== null && image.max !== null"
                    class="row items-center no-wrap q-mt-sm text-caption text-grey-8 grid-map-viewer__legend"
                >
                    <span>{{
                        formatValue(image.min, image.min, image.max)
                    }}</span>
                    <div
                        class="col q-mx-sm grid-map-viewer__ramp"
                        :style="{ background: TURBO_GRADIENT }"
                    ></div>
                    <span>{{
                        formatValue(image.max, image.min, image.max)
                    }}</span>
                    <span
                        v-if="image.known < 1"
                        class="row items-center no-wrap q-ml-md"
                    >
                        <span class="grid-map-viewer__swatch q-mr-xs"></span>
                        no data
                    </span>
                </div>
            </div>

            <div class="col-12 col-md-5">
                <!-- Not a <table>: the topic table's cell styles would apply -->
                <dl class="q-ma-none grid-map-viewer__facts">
                    <div
                        v-for="fact in facts"
                        :key="fact.label"
                        class="row no-wrap justify-between q-gutter-x-md"
                    >
                        <dt>{{ fact.label }}</dt>
                        <dd class="q-ma-none">{{ fact.value }}</dd>
                    </div>
                </dl>
            </div>
        </div>

        <TopicScrubber
            v-if="timeline.total > 1"
            class="q-mt-md"
            :timeline="timeline"
            :messages="messages"
            :position="cursor.position.value"
            :current="cursor.current.value"
            :is-pending="cursor.isPending.value"
            :is-unavailable="cursor.isUnavailable.value"
            unit="Map"
            playable
            :is-playing="cursor.isPlaying.value"
            @seek="cursor.seek"
            @toggle-play="cursor.togglePlay"
        />

        <q-expansion-item
            v-if="hasMessage"
            dense
            dense-toggle
            label="Message fields"
            header-class="text-grey-8 q-px-none"
            class="q-mt-md grid-map-viewer__fields"
        >
            <div class="relative-position">
                <q-btn
                    aria-label="Copy JSON"
                    icon="sym_o_content_copy"
                    flat
                    round
                    dense
                    size="sm"
                    color="grey-7"
                    class="absolute-top-right q-ma-xs"
                    @click="copyFields"
                >
                    <q-tooltip>Copy JSON</q-tooltip>
                </q-btn>
                <pre
                    class="q-ma-none q-pa-sm bg-grey-1 rounded-borders text-code"
                    >{{ fieldsJson }}</pre>
            </div>
        </q-expansion-item>
    </div>
</template>

<script setup lang="ts">
import { copyToClipboard as quasarCopy } from 'quasar';
import type { RangeRequest } from 'src/composables/use-rosmsg-preview';
import { notify } from 'src/services/notify';
import { computed, ref, watch } from 'vue';
import type { GridMapLayer } from './grid-map';
import {
    formatValue,
    layerImage,
    layerShape,
    TURBO_GRADIENT,
} from './grid-map';
import type { LoadingProgress } from './loading-progress';
import PendingOverlay from './timeline/pending-overlay.vue';
import TopicScrubber from './timeline/topic-scrubber.vue';
import type { TimedMessage, TopicTimeline } from './timeline/topic-timeline';
import { useFrameCursor } from './timeline/use-frame-cursor';

interface GridMapMessage {
    header?: { frame_id?: string };
    info?: {
        resolution?: number;
        length_x?: number;
        length_y?: number;
        pose?: { position?: { x?: number; y?: number; z?: number } };
    };
    layers?: string[];
    basic_layers?: string[];
    data?: GridMapLayer[];
    outer_start_index?: number;
    inner_start_index?: number;
}

const properties = withDefaults(
    defineProps<{
        messages: (TimedMessage & { data?: GridMapMessage })[];
        totalCount: number;
        topicName: string;
        /** Set while the first message loads. */
        loading?: LoadingProgress;
        timeline?: TopicTimeline;
        isLoading?: boolean;
    }>(),
    {
        loading: undefined,
        // Shown with no messages while the first one loads
        timeline: () => ({ total: 0, covered: [], gaps: [] }),
        isLoading: false,
    },
);

const emit = defineEmits<{ 'load-range': [request: RangeRequest] }>();

/** Maps kept in memory around the playhead. */
const RETAINED_MAPS = 60;

const cursor = useFrameCursor({
    messages: () => properties.messages,
    timeline: () => properties.timeline,
    isLoading: () => properties.isLoading,
    load: (request) => {
        emit('load-range', request);
    },
    retain: RETAINED_MAPS,
    ahead: 5,
});

const message = computed<GridMapMessage | undefined>(
    () => (cursor.current.value as { data?: GridMapMessage } | undefined)?.data,
);
const hasMessage = computed(() => message.value !== undefined);
const layers = computed(() => message.value?.layers ?? []);
const layerOptions = computed(() =>
    layers.value.map((layer) => ({ label: layer, value: layer })),
);

const selectedLayer = ref('');
watch(
    layers,
    (names) => {
        const first = names[0];
        if (first !== undefined && !names.includes(selectedLayer.value)) {
            selectedLayer.value = first;
        }
    },
    { immediate: true },
);

const image = computed(() => {
    const current = message.value;
    if (!current) return null;
    const layer = current.data?.[layers.value.indexOf(selectedLayer.value)];
    if (!layer) return null;
    return layerImage(
        layer,
        current.outer_start_index ?? 0,
        current.inner_start_index ?? 0,
    );
});

const canvasReference = ref<HTMLCanvasElement | null>(null);
watch(
    [image, canvasReference],
    ([current, canvas]) => {
        if (!current || !canvas) return;
        canvas.width = current.cols;
        canvas.height = current.rows;
        canvas
            .getContext('2d')
            ?.putImageData(
                new ImageData(
                    current.pixels as Uint8ClampedArray<ArrayBuffer>,
                    current.cols,
                    current.rows,
                ),
                0,
                0,
            );
    },
    { flush: 'post' },
);

// --- Facts ---
const meters = (value: number | undefined, digits = 2): string =>
    value === undefined ? '–' : `${value.toFixed(digits)} m`;

const orDash = (value: string | undefined): string =>
    value === undefined || value === '' ? '–' : value;

function sizeOf(info: GridMapMessage['info']): string | undefined {
    if (info?.length_x === undefined || info.length_y === undefined) return;
    return `${info.length_x.toFixed(2)} × ${info.length_y.toFixed(2)} m`;
}

function cellsOf(current: GridMapMessage | undefined): string | undefined {
    const layer = current?.data?.[0];
    const shape = layer ? layerShape(layer) : null;
    if (!shape) return;
    return `${String(shape.rows)} × ${String(shape.cols)}`;
}

function centerOf(info: GridMapMessage['info']): string | undefined {
    const position = info?.pose?.position;
    if (!position) return;
    return [position.x, position.y, position.z]
        .map((value) => (value ?? 0).toFixed(2))
        .join(', ');
}

const facts = computed(() => {
    const current = message.value;
    const info = current?.info;
    const known = image.value?.known;
    return [
        { label: 'Frame', value: orDash(current?.header?.frame_id) },
        {
            label: 'Resolution',
            value: meters(info?.resolution, resolutionDigits(info?.resolution)),
        },
        { label: 'Size', value: orDash(sizeOf(info)) },
        { label: 'Cells', value: orDash(cellsOf(current)) },
        { label: 'Center', value: orDash(centerOf(info)) },
        {
            label: 'With data',
            value: orDash(
                known === undefined
                    ? undefined
                    : `${String(Math.round(known * 100))} %`,
            ),
        },
        {
            label: 'Basic layers',
            value: orDash(current?.basic_layers?.join(', ')),
        },
    ];
});

function resolutionDigits(resolution: number | undefined): number {
    if (!resolution) return 2;
    return Math.min(4, Math.max(2, 1 - Math.floor(Math.log10(resolution))));
}

// --- Message fields ---
// The layers' values are summarized: a 200 × 200 map is 40 000 numbers each.
const fieldsJson = computed(() => {
    const current = message.value;
    if (!current) return '';
    const summary = {
        ...current,
        data: current.data?.map((layer, index) => ({
            layer: current.layers?.[index],
            layout: layer.layout,
            data: `Float32[${String(layer.data?.length ?? 0)}]`,
        })),
    };
    return JSON.stringify(
        summary,
        (_, value: unknown) =>
            typeof value === 'bigint' ? value.toString() : value,
        2,
    );
});

async function copyFields(): Promise<void> {
    await quasarCopy(fieldsJson.value);
    notify.success('Copied');
}
</script>

<style scoped>
.grid-map-viewer__layers {
    border: 1px solid #e0e0e0;
    flex-wrap: wrap;
}

.grid-map-viewer__map {
    display: flex;
    align-items: center;
    justify-content: center;
    height: var(--preview-stage-height, 320px);
    padding: 8px;
    border-radius: 4px;
    /* Unknown cells are transparent and show this checkerboard */
    background: repeating-conic-gradient(#ececec 0 25%, #f8f8f8 0 50%) 0 0 /
        12px 12px;
}

.grid-map-viewer__canvas {
    max-width: 100%;
    max-height: 100%;
    aspect-ratio: auto;
    image-rendering: pixelated;
    /* Scale the canvas up to fill the area, keeping its aspect ratio */
    width: 100%;
    height: 100%;
    object-fit: contain;
}

.grid-map-viewer__legend {
    font-variant-numeric: tabular-nums;
}

.grid-map-viewer__ramp {
    height: 8px;
    border-radius: 2px;
}

.grid-map-viewer__swatch {
    display: inline-block;
    width: 10px;
    height: 10px;
    border: 1px solid #ccc;
    background: repeating-conic-gradient(#ddd 0 25%, #fff 0 50%) 0 0 / 5px 5px;
}

.grid-map-viewer__facts {
    font-size: 13px;
}

.grid-map-viewer__facts > div {
    padding: 7px 0;
    border-bottom: 1px solid #f0f0f0;
}

.grid-map-viewer__facts > div:last-child {
    border-bottom: 0;
}

.grid-map-viewer__facts dd {
    text-align: right;
    color: #6b6b70;
    font-variant-numeric: tabular-nums;
    overflow-wrap: anywhere;
}

.text-code {
    font-family: monospace;
    font-size: 11px;
    overflow-x: auto;
    max-height: 360px;
}

@media (max-width: 599px) {
    .grid-map-viewer__map {
        height: 240px;
    }
}
</style>
