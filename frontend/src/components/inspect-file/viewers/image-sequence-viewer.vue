<template>
    <div
        class="image-sequence-viewer rounded-borders overflow-hidden"
        tabindex="0"
        @keydown="onKeyDown"
    >
        <!-- Viewport -->
        <div
            class="viewport relative-position flex flex-center"
            :class="{ 'overflow-auto': isUltraWide }"
            @click="togglePlay"
        >
            <canvas
                ref="canvasReference"
                class="preview-canvas"
                :class="{ 'ultra-wide': isUltraWide }"
            />

            <div
                v-if="renderError"
                class="absolute-center text-negative bg-white q-pa-md rounded-borders text-center"
                style="max-width: 80%"
                @click.stop
            >
                <q-icon name="sym_o_warning" size="sm" />
                <div class="q-mt-xs">{{ renderError }}</div>
            </div>
            <div
                v-else-if="messages.length === 0"
                class="absolute-center column items-center text-grey-5"
            >
                <q-spinner-dots size="2em" color="primary" />
                <div class="q-mt-sm text-caption">Loading frames…</div>
            </div>

            <div
                v-if="isLoading && messages.length > 0"
                class="loading-indicator text-caption"
            >
                <q-spinner size="12px" color="primary" class="q-mr-xs" />
                Loading frames · {{ messages.length }} / {{ totalCount }}
            </div>
        </div>

        <!-- Controls -->
        <div class="controls">
            <div
                ref="timelineReference"
                class="timeline"
                @pointerdown="onScrubStart"
                @pointermove="onScrubMove"
                @pointerup="onScrubEnd"
                @pointercancel="onScrubEnd"
            >
                <svg
                    class="timeline-svg"
                    :viewBox="`0 0 1000 12`"
                    preserveAspectRatio="none"
                >
                    <rect x="0" y="4" width="1000" height="4" class="track" />
                    <!-- Time ranges covered by loaded frames -->
                    <rect
                        v-for="(segment, index) in coverage"
                        :key="index"
                        :x="segment.x"
                        y="4"
                        :width="segment.width"
                        height="4"
                        class="buffered"
                    />
                    <!-- Played portion -->
                    <rect
                        x="0"
                        y="4"
                        :width="playedFraction * 1000"
                        height="4"
                        class="played"
                    />
                </svg>
                <div
                    class="playhead"
                    :style="{ left: `${(playedFraction * 100).toFixed(3)}%` }"
                />
            </div>

            <div class="row items-center no-wrap q-gutter-x-xs">
                <q-btn
                    flat
                    dense
                    round
                    color="primary"
                    :icon="isPlaying ? 'sym_o_pause' : 'sym_o_play_arrow'"
                    @click="togglePlay"
                >
                    <q-tooltip
                        >{{ isPlaying ? 'Pause' : 'Play' }} (space)</q-tooltip
                    >
                </q-btn>
                <q-btn
                    aria-label="Previous frame"
                    flat
                    dense
                    round
                    size="sm"
                    color="grey-8"
                    icon="sym_o_skip_previous"
                    @click="previousFrame"
                >
                    <q-tooltip>Previous frame (←)</q-tooltip>
                </q-btn>
                <q-btn
                    aria-label="Next frame"
                    flat
                    dense
                    round
                    size="sm"
                    color="grey-8"
                    icon="sym_o_skip_next"
                    @click="nextFrame"
                >
                    <q-tooltip>Next frame (→)</q-tooltip>
                </q-btn>

                <div class="time-display text-caption q-ml-sm">
                    <span
                        class="fixed-slot"
                        :style="{ minWidth: slotWidth(durationLabel) }"
                        >{{ formatDuration(playhead) }}</span
                    >
                    <span class="text-grey-6"> / {{ durationLabel }}</span>
                </div>

                <q-space />

                <div
                    v-if="frameNumber !== undefined"
                    class="frame-number text-caption text-grey-6 q-mr-sm gt-xs"
                >
                    Frame
                    <span
                        class="fixed-slot"
                        :style="{ minWidth: slotWidth(frameCountLabel) }"
                        >{{ formatCount(frameNumber) }}</span
                    >
                    <template v-if="topicMessageCount > 0">
                        / {{ frameCountLabel }}
                    </template>
                </div>

                <q-btn-dropdown
                    flat
                    dense
                    no-caps
                    color="grey-8"
                    :label="`${formatSpeed(speed)}×`"
                    content-class="speed-menu"
                >
                    <q-list dense>
                        <q-item
                            v-for="option in SPEED_OPTIONS"
                            :key="option"
                            v-close-popup
                            clickable
                            :active="option === speed"
                            @click="() => setSpeed(option)"
                        >
                            <q-item-section>
                                {{ formatSpeed(option) }}×
                                <span
                                    v-if="option === 1"
                                    class="text-caption text-grey-6"
                                >
                                    capture speed
                                </span>
                            </q-item-section>
                        </q-item>
                    </q-list>
                    <q-tooltip>Playback speed</q-tooltip>
                </q-btn-dropdown>
            </div>
        </div>

        <!-- Metadata Footer -->
        <div class="metadata-footer q-px-md q-py-xs text-caption text-grey-6">
            <div>{{ formatWallTime(currentMessage?.logTime) }}</div>
            <div class="text-center">
                {{
                    currentMessage?.data?.encoding ||
                    currentMessage?.data?.format ||
                    'unknown encoding'
                }}
                <q-tooltip
                    v-if="
                        (!currentMessage?.data?.encoding &&
                            !currentMessage?.data?.format) ||
                        currentMessage?.data?.encoding === 'unknown'
                    "
                >
                    Magic bytes: {{ magicBytes }}
                </q-tooltip>
            </div>
            <div class="text-right">{{ frameSize }}</div>
        </div>
    </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useImageDecoder } from '../../../composables/use-image-decoder';

const properties = withDefaults(
    defineProps<{
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        messages: any[];
        totalCount: number;
        isLoading?: boolean;
        /** Only every n-th frame is loaded (1 = all frames) */
        sampleStride?: number;
        /** Whether more frames can still be loaded in the background */
        canRefine?: boolean;
        /** Messages of the topic in the recording, loaded or not */
        topicMessageCount?: number;
    }>(),
    {
        isLoading: false,
        sampleStride: 1,
        canRefine: false,
        topicMessageCount: 0,
    },
);

const emit = defineEmits(['load-more', 'pause-preview', 'load-window']);

const SPEED_OPTIONS = [0.25, 0.5, 1, 2, 4, 8];

// --- Recording time base ---
const startTime = computed<bigint>(
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return
    () => properties.messages[0]?.logTime ?? 0n,
);

const frameTimes = computed<number[]>(() =>
    properties.messages.map(
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        (message) => Number(message.logTime - startTime.value) / 1e9,
    ),
);

/** Duration of the recording in seconds (first to last loaded frame) */
const duration = computed(() => frameTimes.value.at(-1) ?? 0);

// --- Playback state ---
const playhead = ref(0); // seconds since the first frame
const isPlaying = ref(false);
const speed = ref(1);

/** Index of the last loaded frame at or before the playhead */
const currentIndex = computed(() => {
    const times = frameTimes.value;
    if (times.length === 0) return 0;
    let low = 0;
    let high = times.length - 1;
    while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        if ((times[mid] ?? 0) <= playhead.value) low = mid;
        else high = mid - 1;
    }
    return low;
});

// eslint-disable-next-line @typescript-eslint/no-unsafe-return
const currentMessage = computed(() => properties.messages[currentIndex.value]);
// eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return
const currentData = computed(() => currentMessage.value?.data);

/**
 * Number of the shown frame in the recording, from 1. It stays the same
 * whether the frame came from the sample or from full-rate playback, and is
 * hidden when the reader could not place the frame exactly.
 */
const frameNumber = computed<number | undefined>(() => {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
    const index = currentMessage.value?.index;
    return typeof index === 'number' ? index + 1 : undefined;
});

const formatCount = (value: number): string => value.toLocaleString('en-US');

const durationLabel = computed(() => formatDuration(duration.value));
const frameCountLabel = computed(() =>
    properties.topicMessageCount > 0
        ? formatCount(properties.topicMessageCount)
        : '',
);

/**
 * Width of a slot that holds a ticking value, sized for the longest value it
 * will show. With tabular figures every digit is 1ch wide, so the playhead
 * keeps its width when it grows from "9:59.9" to "10:00.0" and the text next
 * to it stays put.
 */
const slotWidth = (longest: string): string => `${String(longest.length)}ch`;

const playedFraction = computed(() =>
    duration.value > 0 ? Math.min(1, playhead.value / duration.value) : 0,
);

/**
 * Time ranges (in timeline units, 0..1000) that are covered by loaded
 * frames. Two consecutive frames are considered contiguous when their
 * spacing is at most twice the typical spacing of the loaded sample, so
 * gaps that still have to be filled show as holes in the buffered bar.
 */
const coverage = computed(() => {
    if (duration.value <= 0) return [];
    // Frames filled in around the playhead are far denser than the sample
    // across the recording; measured together, every gap of the sample would
    // look like a hole. Each kind is measured on its own spacing.
    const sampled: number[] = [];
    const dense: number[] = [];
    for (const [index, message] of properties.messages.entries()) {
        const time = frameTimes.value[index] ?? 0;
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        if (message.dense) dense.push(time);
        else sampled.push(time);
    }
    return [
        ...coverageSegments(sampled, duration.value / (sampled.length - 1)),
        ...coverageSegments(dense, typicalSpacing(dense)),
    ];
});

/** Median spacing of consecutive times, the frame interval of a dense run. */
const typicalSpacing = (times: number[]): number => {
    const gaps: number[] = [];
    for (let index = 1; index < times.length; index++) {
        gaps.push((times[index] ?? 0) - (times[index - 1] ?? 0));
    }
    gaps.sort((a, b) => a - b);
    return gaps[Math.floor(gaps.length / 2)] ?? 0;
};

const coverageSegments = (
    times: number[],
    typicalGap: number,
): { x: number; width: number }[] => {
    if (times.length < 2 || !(typicalGap > 0)) return [];
    const maxGap = typicalGap * 2;
    const scale = 1000 / duration.value;
    const segments: { x: number; width: number }[] = [];
    let segmentStart = times[0] ?? 0;
    let previous = segmentStart;
    for (const t of times.slice(1)) {
        if (t - previous > maxGap) {
            segments.push({
                x: segmentStart * scale,
                width: Math.max(2, (previous - segmentStart) * scale),
            });
            segmentStart = t;
        }
        previous = t;
    }
    segments.push({
        x: segmentStart * scale,
        width: Math.max(2, (previous - segmentStart) * scale),
    });
    return segments;
};

// --- Playback loop (real time × speed) ---
let animationFrame: number | null = null;
let lastTick = 0;

// --- Full-rate window ahead of the playhead ---
// The sample across the recording keeps only every n-th frame, which plays
// back as a slide show. While playing, every frame just ahead of the playhead
// is loaded as well, the way desktop players read ahead. Frames the playhead
// has left behind are dropped again by the loader, so memory stays bounded.

/** Seconds of recording loaded ahead of the playhead. */
const WINDOW_AHEAD_S = 10;
/** Load the next window once less than this much is left of the current. */
const WINDOW_REFILL_S = 4;
/**
 * Above this speed the sample alone plays smoothly enough, and a window could
 * not be read as fast as it is played through.
 */
const WINDOW_MAX_SPEED = 2;

/**
 * Full-rate frames this far behind the playhead are kept by the loader at
 * each request; older ones are dropped (`WINDOW_KEEP_BEHIND_NS`).
 */
const WINDOW_KEEP_BEHIND_S = 2;
/** Wait this long before asking again after a window failed to load. */
const WINDOW_RETRY_MS = 2000;

/**
 * Full-rate range held or being loaded, in seconds since the first frame.
 * Its start follows the loader's eviction, so seeking back into a range
 * whose frames were dropped loads them again.
 */
let windowFrom = NaN;
let windowUntil = NaN;
let windowRequest = 0;
let retryAfter = 0;

const requestWindow = (): void => {
    if (properties.sampleStride <= 1 || speed.value > WINDOW_MAX_SPEED) {
        return;
    }
    const at = playhead.value;
    if (at >= windowFrom && at + WINDOW_REFILL_S <= windowUntil) return;
    if (performance.now() < retryAfter) return;
    // Continue where the current window ends, unless the playhead jumped
    const continues = at >= windowFrom && at <= windowUntil;
    const from = continues ? windowUntil : at;
    const until = Math.min(duration.value, at + WINDOW_AHEAD_S);
    if (until <= from) return;
    windowFrom = Math.max(
        continues ? windowFrom : at,
        at - WINDOW_KEEP_BEHIND_S,
    );
    windowUntil = until;
    const request = ++windowRequest;
    const onFailed = (): void => {
        // A newer request already replaced this one's range
        if (request !== windowRequest) return;
        windowFrom = NaN;
        windowUntil = NaN;
        retryAfter = performance.now() + WINDOW_RETRY_MS;
    };
    const toLogTime = (seconds: number): bigint =>
        startTime.value + BigInt(Math.round(seconds * 1e9));
    emit(
        'load-window',
        toLogTime(from),
        toLogTime(until),
        toLogTime(at),
        onFailed,
    );
};

const tick = (now: number): void => {
    if (!isPlaying.value) return;
    const elapsed = (now - lastTick) / 1000;
    lastTick = now;
    let next = playhead.value + elapsed * speed.value;
    if (next > duration.value) next = 0; // loop
    playhead.value = next;
    requestWindow();
    animationFrame = requestAnimationFrame(tick);
};

const play = (): void => {
    if (isPlaying.value || properties.messages.length === 0) return;
    // Nothing to show yet (or nothing decodable): do not start the clock
    if (!isDecoded.value || renderError.value) return;
    isPlaying.value = true;
    lastTick = performance.now();
    animationFrame = requestAnimationFrame(tick);
};

const pause = (): void => {
    isPlaying.value = false;
    if (animationFrame !== null) cancelAnimationFrame(animationFrame);
    animationFrame = null;
};

const togglePlay = (): void => {
    if (isPlaying.value) pause();
    else play();
};

const setSpeed = (value: number): void => {
    speed.value = value;
};

const stepFrame = (direction: 1 | -1): void => {
    pause();
    const times = frameTimes.value;
    if (times.length === 0) return;
    const next = Math.min(
        times.length - 1,
        Math.max(0, currentIndex.value + direction),
    );
    playhead.value = times[next] ?? 0;
};

// --- Scrubbing ---
const timelineReference = ref<HTMLDivElement | null>(null);
let scrubbing = false;
let wasPlaying = false;

const seekToEvent = (event: PointerEvent): void => {
    if (!timelineReference.value) return;
    const rect = timelineReference.value.getBoundingClientRect();
    const fraction = Math.min(
        1,
        Math.max(0, (event.clientX - rect.left) / rect.width),
    );
    playhead.value = fraction * duration.value;
};

const onScrubStart = (event: PointerEvent): void => {
    scrubbing = true;
    wasPlaying = isPlaying.value;
    pause();
    timelineReference.value?.setPointerCapture(event.pointerId);
    seekToEvent(event);
};

const onScrubMove = (event: PointerEvent): void => {
    if (scrubbing) seekToEvent(event);
};

const onScrubEnd = (): void => {
    if (!scrubbing) return;
    scrubbing = false;
    if (wasPlaying) play();
};

// --- Keyboard ---
const onKeyDown = (event: KeyboardEvent): void => {
    const target = event.target as HTMLElement | null;
    if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) {
        return;
    }
    switch (event.key) {
        case ' ': {
            event.preventDefault();
            togglePlay();
            break;
        }
        case 'ArrowRight': {
            stepFrame(1);
            break;
        }
        case 'ArrowLeft': {
            stepFrame(-1);
            break;
        }
        default: {
            break;
        }
    }
};

const previousFrame = (): void => {
    stepFrame(-1);
};

const nextFrame = (): void => {
    stepFrame(1);
};

// --- Rendering ---
const canvasReference = ref<HTMLCanvasElement | null>(null);
const { draw, prefetch, renderError, isDecoded, isUltraWide } = useImageDecoder(
    canvasReference,
    currentData,
);

// Decode the next frames while the current one is shown
watch(currentIndex, (index) => {
    prefetch(
        properties.messages
            .slice(index + 1, index + 7)
            // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return
            .map((message) => message.data),
    );
});

onMounted(() => {
    if (currentData.value) draw();
    // Re-expanded with a finished sampled load: continue refining
    if (
        !properties.isLoading &&
        properties.canRefine &&
        properties.messages.length > 0
    ) {
        emit('load-more');
    }
});

onUnmounted(() => {
    pause();
});

watch(
    () => properties.messages.length,
    (count) => {
        if (count > 100 && !isDecoded.value && !renderError.value) {
            renderError.value =
                'Timeout: No valid frame found after 100 messages';
        }
    },
);

watch(renderError, (error) => {
    if (error) {
        pause();
        emit('pause-preview');
    }
});

// --- Background refinement ---
// Once a load finished, ask for the next (denser) sample until every frame
// (or the frame budget) is loaded. The playback keeps running meanwhile.
watch(
    () => properties.isLoading,
    (loading, wasLoading) => {
        if (
            wasLoading &&
            !loading &&
            !renderError.value &&
            properties.canRefine &&
            properties.messages.length > 0
        ) {
            setTimeout(() => {
                if (properties.canRefine && !properties.isLoading) {
                    emit('load-more');
                }
            }, 250);
        }
    },
);

// --- Formatting ---
const formatDuration = (seconds: number): string => {
    if (!Number.isFinite(seconds) || seconds < 0) return '0:00.0';
    const minutes = Math.floor(seconds / 60);
    const rest = seconds - minutes * 60;
    return `${String(minutes)}:${rest.toFixed(1).padStart(4, '0')}`;
};

const formatSpeed = (value: number): string =>
    Number.isInteger(value)
        ? String(value)
        : value.toFixed(2).replace(/0$/, '');

const formatWallTime = (nano: bigint | undefined): string => {
    if (nano === undefined) return '';
    const date = new Date(Number(nano / 1_000_000n));
    if (Number.isNaN(date.getTime())) return 'Invalid time';
    return date.toISOString().replace('T', ' ').replace('Z', ' UTC');
};

const frameSize = computed(() => {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
    const data = currentMessage.value?.data?.data;
    if (!data) return null;
    let bytes = 0;
    if (data instanceof Uint8Array) {
        bytes = data.byteLength;
    } else if (Array.isArray(data)) {
        bytes = data.length;
    }
    if (bytes < 1024) return `${String(bytes)} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
});

const magicBytes = computed(() => {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
    const data = currentData.value?.data;
    if (!data) return '';
    let bytes: Uint8Array | number[] = [];
    if (data instanceof Uint8Array) {
        bytes = data.slice(0, 4);
    } else if (Array.isArray(data)) {
        bytes = data.slice(0, 4);
    } else {
        return '';
    }
    return [...bytes]
        .map((b) => `0x${b.toString(16).toUpperCase().padStart(2, '0')}`)
        .join(' ');
});
</script>

<style scoped>
.image-sequence-viewer {
    background: #fff;
    border: 1px solid #e0e0e0;
    outline: none;
}

.image-sequence-viewer:focus-visible {
    box-shadow: 0 0 0 2px #1976d2;
}

.viewport {
    height: var(--preview-stage-height, 420px);
    background: #f5f5f5;
    cursor: pointer;
}

.preview-canvas {
    max-width: 100%;
    max-height: 100%;
    object-fit: contain;
}

.preview-canvas.ultra-wide {
    max-width: none;
    width: auto;
    height: 100%;
    object-fit: cover;
}

.loading-indicator {
    position: absolute;
    top: 8px;
    left: 8px;
    background: rgba(255, 255, 255, 0.9);
    color: #424242;
    padding: 2px 8px;
    border-radius: 4px;
    display: flex;
    align-items: center;
}

.controls {
    padding: 8px 12px 4px;
    border-top: 1px solid #e0e0e0;
}

.timeline {
    position: relative;
    height: 14px;
    cursor: pointer;
    touch-action: none;
    margin-bottom: 4px;
}

.timeline-svg {
    width: 100%;
    height: 100%;
    display: block;
}

.track {
    fill: #e0e0e0;
}

.buffered {
    fill: #bdbdbd;
}

.played {
    fill: #1976d2;
}

.playhead {
    position: absolute;
    top: 0;
    width: 12px;
    height: 12px;
    margin-left: -6px;
    background: #1976d2;
    border: 2px solid #fff;
    border-radius: 50%;
    box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.2);
    pointer-events: none;
}

.time-display {
    white-space: nowrap;
    color: #424242;
}

.frame-number {
    white-space: nowrap;
}

/* Ticking values grow to the left, so the label before them never moves */
.fixed-slot {
    display: inline-block;
    text-align: right;
}

/*
 * Three equal outer columns keep the encoding centered while the timestamp and
 * the frame size change width from frame to frame. `minmax(0, 1fr)` lets the
 * outer columns shrink below their text on narrow screens, so the long
 * timestamp wraps instead of widening its column and pushing the encoding
 * off-center.
 */
.metadata-footer {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
    gap: 16px;
}

.metadata-footer > * {
    overflow-wrap: anywhere;
}
</style>
