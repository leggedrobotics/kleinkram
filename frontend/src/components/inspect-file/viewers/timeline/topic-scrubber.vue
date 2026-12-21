<template>
    <div class="topic-scrubber row items-center no-wrap">
        <q-btn
            v-if="playable"
            round
            flat
            dense
            size="sm"
            color="grey-9"
            :aria-label="isPlaying ? 'Pause' : 'Play'"
            :icon="isPlaying ? 'sym_o_pause' : 'sym_o_play_arrow'"
            @click="togglePlay"
        >
            <q-tooltip>{{ isPlaying ? 'Pause' : 'Play' }}</q-tooltip>
        </q-btn>
        <q-btn
            :aria-label="`Previous ${unit.toLowerCase()}`"
            round
            flat
            dense
            size="sm"
            color="grey-8"
            icon="sym_o_skip_previous"
            :disable="position <= 0"
            @click="previous"
        />
        <q-btn
            :aria-label="`Next ${unit.toLowerCase()}`"
            round
            flat
            dense
            size="sm"
            color="grey-8"
            icon="sym_o_skip_next"
            :disable="position >= timeline.total - 1"
            @click="next"
        />

        <div
            ref="trackElement"
            class="topic-scrubber__track col"
            role="slider"
            tabindex="0"
            :aria-label="`${unit} in the recording`"
            :aria-valuemin="1"
            :aria-valuemax="Math.max(1, timeline.total)"
            :aria-valuenow="position + 1"
            @pointerdown="onPointerDown"
            @pointermove="onPointerMove"
            @pointerup="onPointerUp"
            @pointercancel="onPointerUp"
            @pointerleave="clearHover"
            @keydown.left.prevent="previous"
            @keydown.right.prevent="next"
            @keydown.home.prevent="first"
            @keydown.end.prevent="last"
        >
            <svg
                class="topic-scrubber__svg"
                viewBox="0 0 1000 12"
                preserveAspectRatio="none"
                aria-hidden="true"
            >
                <defs>
                    <pattern
                        :id="hatchId"
                        width="4"
                        height="4"
                        patternUnits="userSpaceOnUse"
                        patternTransform="rotate(45)"
                    >
                        <rect width="2" height="4" class="hatch" />
                    </pattern>
                </defs>
                <rect x="0" y="3" width="1000" height="6" class="base" />
                <rect
                    v-for="(span, index) in coveredRects"
                    :key="`c${index}`"
                    :x="span.x"
                    y="3"
                    :width="span.width"
                    height="6"
                    class="covered"
                />
                <rect
                    v-for="(span, index) in gapRects"
                    :key="`g${index}`"
                    :x="span.x"
                    y="3"
                    :width="span.width"
                    height="6"
                    :fill="`url(#${hatchId})`"
                />
                <rect
                    v-for="(run, index) in loadedRuns"
                    :key="`l${index}`"
                    :x="run.x"
                    y="1"
                    :width="run.width"
                    height="10"
                    class="loaded"
                />
            </svg>
            <div
                class="topic-scrubber__playhead"
                :style="{ left: percent(playheadFraction) }"
            />
            <div
                v-if="hover"
                class="topic-scrubber__tip"
                :style="{ left: percent(hover.fraction) }"
            >
                {{ hover.label }}
            </div>
        </div>

        <div
            class="topic-scrubber__label text-caption text-no-wrap"
            :style="{ minWidth: labelWidth }"
        >
            <q-icon
                v-if="isUnavailable"
                name="sym_o_error"
                size="14px"
                color="negative"
                class="q-mr-xs"
            >
                <q-tooltip>
                    This {{ unit.toLowerCase() }} could not be loaded. Pick it
                    again to retry.
                </q-tooltip>
            </q-icon>
            <q-spinner
                v-else-if="isPending"
                size="12px"
                color="grey-7"
                class="q-mr-xs"
            />
            {{ unit }}
            <span class="topic-scrubber__number">{{
                formatCount(position + 1)
            }}</span>
            / {{ formatCount(timeline.total) }}
            <template v-if="timeLabel"> · {{ timeLabel }}</template>
        </div>
    </div>
</template>

<script setup lang="ts">
import { computed, ref, useId } from 'vue';
import {
    clockWithMillis,
    fractionOf,
    fractionOfPosition,
    positionAtFraction,
    timeOfPosition,
    type TimedMessage,
    type TopicTimeline,
} from './topic-timeline';

const properties = withDefaults(
    defineProps<{
        timeline: TopicTimeline;
        /** Loaded messages, in time order. */
        messages: TimedMessage[];
        /** Position of the picked message. */
        position: number;
        /** The message on screen, which may still be a neighbor. */
        current?: TimedMessage | undefined;
        isPending?: boolean;
        /** Whether the picked message failed to load. */
        isUnavailable?: boolean;
        /** What one message is called in the label ("Scan", "Map"). */
        unit?: string;
        playable?: boolean;
        isPlaying?: boolean;
    }>(),
    {
        current: undefined,
        isPending: false,
        isUnavailable: false,
        unit: 'Message',
        playable: false,
        isPlaying: false,
    },
);

const emit = defineEmits<{
    seek: [position: number];
    'toggle-play': [];
}>();

const togglePlay = (): void => {
    emit('toggle-play');
};
const previous = (): void => {
    emit('seek', properties.position - 1);
};
const next = (): void => {
    emit('seek', properties.position + 1);
};
const first = (): void => {
    emit('seek', 0);
};
const last = (): void => {
    emit('seek', properties.timeline.total - 1);
};

const hatchId = `scrubber-hatch-${useId()}`;
const trackElement = ref<HTMLElement | null>(null);

/** Track units are 0 to 1000, the SVG's width. */
const BINS = 1000;
/** Narrowest mark, so that a single loaded message stays visible. */
const MIN_MARK = 2;

const durationSeconds = computed(() => {
    const { start, end } = properties.timeline;
    return start !== undefined && end !== undefined && end > start
        ? Number(end - start) / 1e9
        : 0;
});

const spanRects = (
    spans: { start: number; end: number }[],
): { x: number; width: number }[] => {
    const duration = durationSeconds.value;
    if (duration <= 0) return [];
    return spans.map((span) => {
        const x = (span.start / duration) * BINS;
        return {
            x,
            width: Math.max(
                MIN_MARK,
                ((span.end - span.start) / duration) * BINS,
            ),
        };
    });
};

const coveredRects = computed(() =>
    durationSeconds.value > 0
        ? spanRects(properties.timeline.covered)
        : [{ x: 0, width: BINS }],
);
const gapRects = computed(() => spanRects(properties.timeline.gaps));

/** Loaded messages as runs of occupied track bins. */
const loadedRuns = computed(() => {
    const occupied = new Uint8Array(BINS + MIN_MARK);
    for (const [order, message] of properties.messages.entries()) {
        const bin = Math.floor(
            fractionOf(properties.timeline, message, order) * (BINS - 1),
        );
        for (let k = 0; k < MIN_MARK; k++) occupied[bin + k] = 1;
    }
    const runs: { x: number; width: number }[] = [];
    let start = -1;
    for (let bin = 0; bin <= BINS; bin++) {
        if (occupied[bin] && start < 0) start = bin;
        if (!occupied[bin] && start >= 0) {
            runs.push({ x: start, width: bin - start });
            start = -1;
        }
    }
    return runs;
});

const playheadFraction = computed(() => {
    const current = properties.current;
    if (current && !properties.isPending) {
        return fractionOf(properties.timeline, current, properties.position);
    }
    return fractionOfPosition(properties.timeline, properties.position);
});

const timeLabel = computed(() => {
    const current = properties.current;
    if (current && !properties.isPending)
        return clockWithMillis(current.logTime);
    const estimated = timeOfPosition(properties.timeline, properties.position);
    return estimated === undefined ? '' : `~${clockWithMillis(estimated)}`;
});

const formatCount = (value: number): string => value.toLocaleString('de-CH');

/**
 * Room for the longest label, so that the track keeps its width, and with
 * it the position under the pointer, while the label changes.
 */
const labelWidth = computed(() => {
    const digits = formatCount(properties.timeline.total).length;
    const spinner = 2;
    const time = durationSeconds.value > 0 ? ' · ~00:00:00.000'.length : 0;
    return `${String(properties.unit.length + 1 + digits * 2 + 3 + time + spinner)}ch`;
});

const percent = (fraction: number): string => `${(fraction * 100).toFixed(3)}%`;

// --- Pointer ---

const hover = ref<{ fraction: number; label: string } | null>(null);
const clearHover = (): void => {
    hover.value = null;
};
let dragging = false;

const fractionAt = (event: PointerEvent): number => {
    const rect = trackElement.value?.getBoundingClientRect();
    if (!rect || rect.width === 0) return 0;
    return Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
};

const describe = (fraction: number): string => {
    const target = positionAtFraction(properties.timeline, fraction);
    const time = timeOfPosition(properties.timeline, target);
    const { start, end } = properties.timeline;
    const at =
        time ??
        (start !== undefined && end !== undefined
            ? start + BigInt(Math.round(Number(end - start) * fraction))
            : undefined);
    return at === undefined
        ? `${properties.unit} ${formatCount(target + 1)}`
        : `${clockWithMillis(at)} · ${properties.unit.toLowerCase()} ${formatCount(target + 1)}`;
};

const onPointerDown = (event: PointerEvent): void => {
    dragging = true;
    trackElement.value?.setPointerCapture(event.pointerId);
    emit('seek', positionAtFraction(properties.timeline, fractionAt(event)));
};

const onPointerMove = (event: PointerEvent): void => {
    const fraction = fractionAt(event);
    hover.value = { fraction, label: describe(fraction) };
    if (dragging) {
        emit('seek', positionAtFraction(properties.timeline, fraction));
    }
};

const onPointerUp = (event: PointerEvent): void => {
    if (!dragging) return;
    dragging = false;
    trackElement.value?.releasePointerCapture(event.pointerId);
};
</script>

<style scoped>
.topic-scrubber {
    gap: 2px;
    min-height: 32px;
}

.topic-scrubber__track {
    position: relative;
    height: 24px;
    margin: 0 8px;
    cursor: pointer;
    touch-action: none;
    outline: none;
    min-width: 80px;
}

.topic-scrubber__track:focus-visible {
    box-shadow: 0 0 0 2px #1976d2;
    border-radius: 4px;
}

.topic-scrubber__svg {
    position: absolute;
    top: 6px;
    left: 0;
    width: 100%;
    height: 12px;
    display: block;
}

.base {
    fill: #ececec;
}

.covered {
    fill: #cfdbee;
}

.hatch {
    fill: #d6d6d6;
}

.loaded {
    fill: #3d70b2;
}

.topic-scrubber__playhead {
    position: absolute;
    top: 2px;
    width: 2px;
    height: 20px;
    margin-left: -1px;
    background: #1d1d1d;
    border-radius: 1px;
    pointer-events: none;
}

.topic-scrubber__playhead::before {
    content: '';
    position: absolute;
    top: -2px;
    left: -4px;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: #1d1d1d;
    border: 2px solid #fff;
}

.topic-scrubber__tip {
    position: absolute;
    bottom: 26px;
    transform: translateX(-50%);
    background: #1d1d1d;
    color: #fff;
    font-size: 11px;
    line-height: 1.4;
    padding: 1px 6px;
    border-radius: 3px;
    white-space: nowrap;
    pointer-events: none;
    z-index: 2;
}

.topic-scrubber__label {
    color: #616161;
    font-variant-numeric: tabular-nums;
    display: flex;
    align-items: center;
    gap: 3px;
    justify-content: flex-end;
}

@media (max-width: 599px) {
    .topic-scrubber {
        flex-wrap: wrap;
    }

    .topic-scrubber__label {
        width: 100%;
        justify-content: flex-end;
    }
}
</style>
