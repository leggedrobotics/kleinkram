<template>
    <div class="point-cloud-viewer">
        <div class="bg-white rounded-borders border-color q-pa-md">
            <div class="row justify-between items-center q-mb-md">
                <div class="row items-center q-gutter-x-sm">
                    <q-badge color="indigo-1" text-color="indigo-9">
                        {{ pointCount.toLocaleString() }} points
                    </q-badge>
                    <div v-if="frameId" class="text-caption text-grey-7">
                        Frame: {{ frameId }}
                    </div>
                </div>
                <div class="row items-center q-gutter-x-sm">
                    <q-btn-toggle
                        v-model="colorMode"
                        :options="colorModeOptions"
                        no-caps
                        unelevated
                        dense
                        size="sm"
                        padding="2px 10px"
                        toggle-color="dark"
                        color="white"
                        text-color="grey-8"
                        class="mode-toggle"
                    />
                    <q-btn
                        :aria-label="
                            theme === 'light'
                                ? 'Dark background'
                                : 'Light background'
                        "
                        :icon="
                            theme === 'light'
                                ? 'sym_o_dark_mode'
                                : 'sym_o_light_mode'
                        "
                        flat
                        round
                        dense
                        size="sm"
                        color="grey-7"
                        @click="toggleTheme"
                    >
                        <q-tooltip>
                            {{ theme === 'light' ? 'Dark' : 'Light' }}
                            background
                        </q-tooltip>
                    </q-btn>
                    <q-btn
                        aria-label="Reset view"
                        icon="sym_o_restart_alt"
                        flat
                        round
                        dense
                        size="sm"
                        color="grey-7"
                        @click="resetView"
                    >
                        <q-tooltip>Reset view</q-tooltip>
                    </q-btn>
                    <q-btn
                        aria-label="Copy metadata"
                        icon="sym_o_content_copy"
                        flat
                        round
                        dense
                        size="sm"
                        color="grey-7"
                        @click="copyRaw"
                    >
                        <q-tooltip>Copy metadata</q-tooltip>
                    </q-btn>
                </div>
            </div>

            <div
                ref="wrapperReference"
                class="canvas-wrapper rounded-borders relative-position overflow-hidden"
                :class="`theme-${theme}`"
                :style="{ background: canvasColors.background }"
                @wheel.prevent="handleWheel"
                @mousedown="startDrag"
                @mousemove="onDrag"
                @mouseup="stopDrag"
                @mouseleave="stopDrag"
                @dblclick="resetView"
            >
                <canvas ref="canvasReference" class="pc-canvas" />
                <PendingOverlay
                    :show="cursor.isPending.value"
                    :failed="cursor.isUnavailable.value"
                    unit="Scan"
                />

                <div
                    v-if="renderError"
                    class="absolute-center text-caption text-negative"
                >
                    {{ renderError }}
                </div>

                <div class="overlay absolute-top-left q-pa-sm">
                    Top · {{ (view.zoom * 100).toFixed(0) }}%
                </div>

                <div v-if="scale" class="overlay legend">
                    <div>{{ scale.label }}</div>
                    <div
                        class="legend-gradient"
                        :style="{ background: scale.gradient }"
                    />
                    <div class="row justify-between">
                        <span>{{ scale.format(scale.low) }}</span>
                        <span>{{ scale.format(scale.high) }}</span>
                    </div>
                </div>

                <div v-if="scaleBar" class="overlay scale-bar">
                    <div>{{ formatMeters(scaleBar.meters) }}</div>
                    <div
                        class="scale-bar-line"
                        :style="{ width: `${scaleBar.pixels}px` }"
                    />
                </div>

                <div class="zoom-buttons column q-gutter-y-xs">
                    <q-btn
                        aria-label="Zoom in"
                        unelevated
                        dense
                        size="sm"
                        icon="sym_o_add"
                        class="zoom-button"
                        @click="zoomIn"
                    />
                    <q-btn
                        aria-label="Zoom out"
                        unelevated
                        dense
                        size="sm"
                        icon="sym_o_remove"
                        class="zoom-button"
                        @click="zoomOut"
                    />
                </div>
            </div>

            <TopicScrubber
                class="q-mt-sm"
                :timeline="timeline"
                :messages="messages"
                :position="cursor.position.value"
                :current="currentMessage"
                :is-pending="cursor.isPending.value"
                :is-unavailable="cursor.isUnavailable.value"
                unit="Scan"
                @seek="cursor.seek"
            />
        </div>
    </div>
</template>

<script setup lang="ts">
import { copyToClipboard as quasarCopy } from 'quasar';
import type { RangeRequest } from 'src/composables/use-rosmsg-preview';
import { notify } from 'src/services/notify';
import {
    computed,
    onBeforeUnmount,
    onMounted,
    ref,
    shallowRef,
    watch,
} from 'vue';
import {
    CANVAS_COLORS,
    colorValues,
    fitFrame,
    parsePointCloud,
    renderTopDown,
    type CanvasTheme,
    type ColorMode,
    type ColorScale,
    type ParsedCloud,
    type ViewState,
} from './point-cloud-render';
import PendingOverlay from './timeline/pending-overlay.vue';
import TopicScrubber from './timeline/topic-scrubber.vue';
import type { TimedMessage, TopicTimeline } from './timeline/topic-timeline';
import { useFrameCursor } from './timeline/use-frame-cursor';

const properties = defineProps<{
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    messages: any[];
    totalCount: number;
    topicName: string;
    timeline: TopicTimeline;
    isLoading?: boolean;
}>();

const emit = defineEmits<{ 'load-range': [request: RangeRequest] }>();

/** Clouds kept in memory around the playhead; each can be megabytes. */
const RETAINED_SCANS = 40;

const cursor = useFrameCursor({
    messages: () => properties.messages as TimedMessage[],
    timeline: () => properties.timeline,
    isLoading: () => properties.isLoading,
    load: (request) => {
        emit('load-range', request);
    },
    retain: RETAINED_SCANS,
});

const canvasReference = ref<HTMLCanvasElement | null>(null);
const wrapperReference = ref<HTMLDivElement | null>(null);

// --- Preferences, remembered per browser ---

const STORAGE_KEY = 'kleinkram.pointCloudPreview';

function loadPreferences(): { theme?: CanvasTheme; colorMode?: ColorMode } {
    try {
        const stored = localStorage.getItem(STORAGE_KEY);
        return stored
            ? (JSON.parse(stored) as {
                  theme?: CanvasTheme;
                  colorMode?: ColorMode;
              })
            : {};
    } catch {
        return {};
    }
}

const preferences = loadPreferences();
const theme = ref<CanvasTheme>(preferences.theme === 'dark' ? 'dark' : 'light');
const preferredColorMode = ref<ColorMode>(preferences.colorMode ?? 'height');

watch([theme, preferredColorMode], () => {
    try {
        localStorage.setItem(
            STORAGE_KEY,
            JSON.stringify({
                theme: theme.value,
                colorMode: preferredColorMode.value,
            }),
        );
    } catch {
        // Storage can be unavailable (private window); the default is fine.
    }
});

const canvasColors = computed(() => CANVAS_COLORS[theme.value]);

// --- Current scan ---

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const currentMessage = computed<any>(() => cursor.current.value);
const frameId = computed<string>(
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return
    () => currentMessage.value?.data?.header?.frame_id ?? '',
);

const renderError = ref<string | null>(null);
const cloud = shallowRef<ParsedCloud | null>(null);

watch(
    currentMessage,
    (message) => {
        renderError.value = null;
        if (!message) {
            cloud.value = null;
            return;
        }
        try {
            // eslint-disable-next-line @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-member-access
            cloud.value = parsePointCloud(message.data);
        } catch (error: unknown) {
            cloud.value = null;
            renderError.value =
                error instanceof Error ? error.message : String(error);
        }
    },
    { immediate: true },
);

const pointCount = computed(() => cloud.value?.count ?? 0);

/**
 * The fit of the first scan with points is kept, so stepping through scans
 * does not jump. An empty scan has nothing to fit and locks nothing.
 */
const frame = computed(() =>
    cloud.value && cloud.value.count > 0 ? fitFrame(cloud.value) : null,
);
const lockedFrame = shallowRef<ReturnType<typeof fitFrame> | null>(null);
watch(
    frame,
    (value) => {
        lockedFrame.value ??= value;
    },
    { immediate: true },
);

/** Sorting for the color bounds happens here, once per scan and mode, not per redraw. */
const coloring = computed(() =>
    cloud.value ? colorValues(cloud.value, colorMode.value) : null,
);

const colorModeOptions = computed(() => [
    { label: 'Height', value: 'height' },
    ...(cloud.value?.intensity
        ? [{ label: 'Intensity', value: 'intensity' }]
        : []),
    { label: 'Range', value: 'range' },
]);

const colorMode = computed<ColorMode>({
    get: () =>
        preferredColorMode.value === 'intensity' && !cloud.value?.intensity
            ? 'height'
            : preferredColorMode.value,
    set: (value) => {
        preferredColorMode.value = value;
    },
});

// --- View ---

const view = ref<ViewState>({ zoom: 1, panX: 0, panY: 0 });
const scale = shallowRef<ColorScale | null>(null);
const scaleBar = ref<{ meters: number; pixels: number } | null>(null);

function resetView(): void {
    view.value = { zoom: 1, panX: 0, panY: 0 };
    lockedFrame.value = frame.value ?? lockedFrame.value;
}

/** Zooms around a point given in CSS pixels from the canvas center. */
function zoomBy(factor: number, aroundX = 0, aroundY = 0): void {
    const current = view.value;
    const zoom = Math.min(200, Math.max(0.05, current.zoom * factor));
    const applied = zoom / current.zoom;
    view.value = {
        zoom,
        panX: aroundX - (aroundX - current.panX) * applied,
        panY: aroundY - (aroundY - current.panY) * applied,
    };
}

function handleWheel(event: WheelEvent): void {
    const canvas = canvasReference.value;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    zoomBy(
        event.deltaY > 0 ? 0.9 : 1.1,
        event.clientX - rect.left - rect.width / 2,
        event.clientY - rect.top - rect.height / 2,
    );
}

const dragStart = ref<{ x: number; y: number } | null>(null);

function startDrag(event: MouseEvent): void {
    dragStart.value = { x: event.clientX, y: event.clientY };
}

function onDrag(event: MouseEvent): void {
    if (!dragStart.value) return;
    view.value = {
        ...view.value,
        panX: view.value.panX + event.clientX - dragStart.value.x,
        panY: view.value.panY + event.clientY - dragStart.value.y,
    };
    dragStart.value = { x: event.clientX, y: event.clientY };
}

function stopDrag(): void {
    dragStart.value = null;
}

function formatMeters(meters: number): string {
    return meters < 1
        ? `${String(Math.round(meters * 100))} cm`
        : `${String(meters)} m`;
}

function toggleTheme(): void {
    theme.value = theme.value === 'light' ? 'dark' : 'light';
}

function zoomIn(): void {
    zoomBy(1.25);
}

function zoomOut(): void {
    zoomBy(0.8);
}

// --- Rendering ---

let frameRequest = 0;

function scheduleRender(): void {
    if (frameRequest) return;
    frameRequest = requestAnimationFrame(() => {
        frameRequest = 0;
        render();
    });
}

function render(): void {
    const canvas = canvasReference.value;
    const context = canvas?.getContext('2d');
    if (!canvas || !context) return;

    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const ratio = window.devicePixelRatio || 1;
    if (
        canvas.width !== Math.round(width * ratio) ||
        canvas.height !== Math.round(height * ratio)
    ) {
        canvas.width = Math.round(width * ratio);
        canvas.height = Math.round(height * ratio);
    }
    context.setTransform(ratio, 0, 0, ratio, 0, 0);

    const fit = lockedFrame.value ?? frame.value;
    if (!cloud.value || !fit || !coloring.value) {
        context.fillStyle = canvasColors.value.background;
        context.fillRect(0, 0, width, height);
        scale.value = null;
        scaleBar.value = null;
        return;
    }

    const result = renderTopDown(
        context,
        width,
        height,
        cloud.value,
        fit,
        coloring.value,
        theme.value,
        view.value,
    );
    scale.value = result.scale;
    scaleBar.value = result.scaleBar;
}

watch([cloud, coloring, theme, view, lockedFrame], scheduleRender, {
    deep: true,
});

let resizeObserver: ResizeObserver | undefined;

onMounted(() => {
    resizeObserver = new ResizeObserver(scheduleRender);
    if (wrapperReference.value) resizeObserver.observe(wrapperReference.value);
    scheduleRender();
});

onBeforeUnmount(() => {
    resizeObserver?.disconnect();
    if (frameRequest) cancelAnimationFrame(frameRequest);
});

async function copyRaw(): Promise<void> {
    if (!currentMessage.value) return;
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
    const meta = {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        ...currentMessage.value.data,
        data: '[Binary Blob Omitted]',
    };
    await quasarCopy(JSON.stringify(meta, null, 2));
    notify.success('Metadata copied');
}
</script>

<style scoped>
.border-color {
    border: 1px solid #e0e0e0;
}

.canvas-wrapper {
    height: var(--preview-stage-height, 480px);
}

.pc-canvas {
    display: block;
    width: 100%;
    height: 100%;
    cursor: grab;
}

.pc-canvas:active {
    cursor: grabbing;
}

.mode-toggle {
    border: 1px solid #d0d0d0;
}

.overlay {
    position: absolute;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 11px;
    pointer-events: none;
}

.theme-light .overlay {
    color: #616161;
}

.theme-dark .overlay {
    color: #9aa0a6;
}

.legend {
    left: 10px;
    bottom: 10px;
    padding: 6px 8px;
    border-radius: 4px;
    min-width: 140px;
}

.theme-light .legend {
    background: rgba(255, 255, 255, 0.85);
}

.theme-dark .legend {
    background: rgba(0, 0, 0, 0.45);
}

.legend-gradient {
    height: 8px;
    border-radius: 2px;
    margin: 4px 0 2px;
}

.scale-bar {
    right: 56px;
    bottom: 14px;
    text-align: center;
}

.scale-bar-line {
    height: 0;
    border-top: 1.5px solid currentColor;
    margin-top: 2px;
}

.zoom-buttons {
    position: absolute;
    right: 10px;
    bottom: 10px;
}

.theme-light .zoom-button {
    background: #fff;
    color: #424242;
    border: 1px solid #ddd;
}

.theme-dark .zoom-button {
    background: rgba(255, 255, 255, 0.08);
    color: #e0e0e0;
    border: 1px solid rgba(255, 255, 255, 0.12);
}
</style>
