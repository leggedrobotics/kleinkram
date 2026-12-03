<template>
    <div class="trajectory-plot">
        <div class="row items-center justify-between q-mb-sm q-gutter-y-xs">
            <q-btn-toggle
                v-model="plane"
                :options="planeOptions"
                no-caps
                unelevated
                dense
                toggle-color="primary"
                color="white"
                text-color="grey-9"
                class="plane-toggle"
            />
            <div class="row items-center no-wrap q-gutter-x-md legend">
                <span class="row items-center no-wrap">
                    <span class="legend__start" />start
                </span>
                <span class="row items-center no-wrap">
                    <span class="legend__end" />end
                </span>
                <span class="row items-center no-wrap q-gutter-x-xs">
                    <span>0 s</span>
                    <span class="legend__ramp" />
                    <span>{{ formatSeconds(duration) }}</span>
                </span>
                <q-btn
                    label="Fit"
                    outline
                    dense
                    no-caps
                    size="sm"
                    color="grey-8"
                    class="q-px-sm"
                    @click="fit"
                />
            </div>
        </div>

        <div
            ref="containerReference"
            class="plot-container rounded-borders relative-position"
            :style="{ height: `${String(height)}px` }"
        >
            <canvas
                ref="canvasReference"
                class="plot-canvas"
                :class="{ dragging: dragStart !== undefined }"
                @pointerdown="onPointerDown"
                @pointermove="onPointerMove"
                @pointerup="onPointerUp"
                @pointerleave="onPointerLeave"
                @wheel.prevent="onWheel"
            />
            <div
                v-if="hovered !== undefined"
                class="plot-tooltip"
                :style="tooltipStyle"
            >
                <div>
                    t {{ formatSeconds(hovered.time) }} ·
                    {{ hovered.speed.toFixed(2) }} m/s
                </div>
                <div>
                    x {{ hovered.x.toFixed(3) }} · y
                    {{ hovered.y.toFixed(3) }} · z {{ hovered.z.toFixed(3) }} m
                </div>
            </div>
        </div>
        <div class="text-caption text-grey-7 q-mt-xs">
            Equal scale · scroll to zoom, drag to pan
        </div>
    </div>
</template>

<script setup lang="ts">
import type { TumTrajectory } from '@kleinkram/shared';
import {
    computed,
    onBeforeUnmount,
    onMounted,
    ref,
    shallowRef,
    watch,
} from 'vue';

type Plane = 'xy' | 'xz' | 'yz';

const properties = defineProps<{
    trajectory: TumTrajectory;
    /** Speed at every pose, m/s */
    speeds: Float64Array;
    /** Pose highlighted from outside, e.g. by hovering a chart */
    highlightIndex: number | undefined;
}>();

const emit = defineEmits<{
    /** Pose under the cursor, or undefined when the cursor leaves */
    hover: [index: number | undefined];
}>();

const planeOptions = [
    { label: 'Top · XY', value: 'xy' },
    { label: 'Side · XZ', value: 'xz' },
    { label: 'Front · YZ', value: 'yz' },
];

const MAX_HEIGHT = 420;
const MIN_HEIGHT = 240;
/** Width from which the plot takes its full height */
const WIDE = 600;
const PADDING = 40;
/** Distance in pixels within which the pointer picks up a pose */
const PICK_RADIUS = 20;
/** Number of colour steps of the time ramp; one path is drawn per step */
const COLOR_STEPS = 48;
const RAMP_START = [158, 202, 225];
const RAMP_END = [8, 48, 107];

const containerReference = ref<HTMLElement | null>(null);
const canvasReference = ref<HTMLCanvasElement | null>(null);
const plane = ref<Plane>('xy');
const width = ref(0);
const hovered = shallowRef<
    | {
          index: number;
          time: number;
          x: number;
          y: number;
          z: number;
          speed: number;
          left: number;
          top: number;
      }
    | undefined
>();
const dragStart = ref<{ x: number; y: number } | undefined>();

/** Centre of the view in metres and its scale in pixels per metre */
let view = { centerH: 0, centerV: 0, scale: 1 };

const duration = computed(() => {
    const { timestamps, count } = properties.trajectory;
    return count > 1 ? (timestamps[count - 1] ?? 0) - (timestamps[0] ?? 0) : 0;
});

const axes = computed((): [Float64Array, Float64Array, string, string] => {
    const { x, y, z } = properties.trajectory;
    if (plane.value === 'xz') return [x, z, 'x', 'z'];
    if (plane.value === 'yz') return [y, z, 'y', 'z'];
    return [x, y, 'x', 'y'];
});

const bounds = computed(() => {
    const [horizontal, vertical] = axes.value;
    let minH = Infinity;
    let maxH = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (const [index, element] of horizontal.entries()) {
        const h = element as number;
        const v = vertical[index] ?? 0;
        if (h < minH) minH = h;
        if (h > maxH) maxH = h;
        if (v < minV) minV = v;
        if (v > maxV) maxV = v;
    }
    return { minH, maxH, minV, maxV };
});

/**
 * Full height next to the charts; on a narrow screen only as tall as the shape
 * of the trajectory needs, so that a long, flat path does not sit in a band of
 * empty space on a phone.
 */
const height = computed(() => {
    const { minH, maxH, minV, maxV } = bounds.value;
    const rangeH = maxH - minH || 1;
    const rangeV = maxV - minV || 1;
    if (width.value >= WIDE) return MAX_HEIGHT;
    const natural = ((width.value - 2 * PADDING) * rangeV) / rangeH;
    return Math.round(
        Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, natural + 2 * PADDING)),
    );
});

function fit(): void {
    const { minH, maxH, minV, maxV } = bounds.value;
    const scale = Math.min(
        (width.value - 2 * PADDING) / (maxH - minH || 1),
        (height.value - 2 * PADDING) / (maxV - minV || 1),
    );
    view = {
        centerH: (minH + maxH) / 2,
        centerV: (minV + maxV) / 2,
        scale: Number.isFinite(scale) && scale > 0 ? scale : 1,
    };
    draw();
}

const toScreenX = (h: number): number =>
    width.value / 2 + (h - view.centerH) * view.scale;
const toScreenY = (v: number): number =>
    height.value / 2 - (v - view.centerV) * view.scale;

/** A round step (1, 2 or 5 times a power of ten) close to `range / count` */
function niceStep(range: number, count: number): number {
    const raw = range / count;
    const power = 10 ** Math.floor(Math.log10(raw));
    const mantissa = raw / power;
    if (mantissa < 1.5) return power;
    if (mantissa < 3.5) return 2 * power;
    if (mantissa < 7.5) return 5 * power;
    return 10 * power;
}

/** Most grid lines drawn along one axis */
const MAX_TICKS = 200;

/**
 * Multiples of `step` from `from` to `to`. Counted by index rather than by
 * adding `step`, which far from the origin can be lost to rounding and
 * never reach `to`.
 */
function ticks(from: number, to: number, step: number): number[] {
    const first = Math.ceil(from / step);
    const last = Math.floor(to / step);
    if (!Number.isFinite(first) || !Number.isFinite(last)) return [];
    const values: number[] = [];
    for (let k = first; k <= last && values.length < MAX_TICKS; k++) {
        values.push(k * step);
    }
    return values;
}

const formatMetres = (value: number, step: number): string =>
    value.toFixed(Math.max(0, -Math.floor(Math.log10(step))));

function rampColor(fraction: number): string {
    const channel = (index: number): number =>
        Math.round(
            (RAMP_START[index] ?? 0) +
                ((RAMP_END[index] ?? 0) - (RAMP_START[index] ?? 0)) * fraction,
        );
    return `rgb(${String(channel(0))}, ${String(channel(1))}, ${String(channel(2))})`;
}

function drawGrid(context: CanvasRenderingContext2D): void {
    const w = width.value;
    const h = height.value;
    const labelH = axes.value[2];
    const labelV = axes.value[3];
    const step = niceStep(w / view.scale, Math.max(3, w / 110));

    context.font = '11px Roboto, sans-serif';
    context.lineWidth = 1;
    context.strokeStyle = '#ececec';
    context.fillStyle = '#888';

    const grid = new Path2D();
    const left = view.centerH - w / 2 / view.scale;
    const right = view.centerH + w / 2 / view.scale;
    for (const g of ticks(left, right, step)) {
        const x = Math.round(toScreenX(g)) + 0.5;
        grid.moveTo(x, 0);
        grid.lineTo(x, h - 18);
        context.fillText(formatMetres(g, step), x + 3, h - 5);
    }
    const bottom = view.centerV - h / 2 / view.scale;
    const top = view.centerV + h / 2 / view.scale;
    for (const g of ticks(bottom, top, step)) {
        const y = Math.round(toScreenY(g)) + 0.5;
        grid.moveTo(34, y);
        grid.lineTo(w, y);
        context.fillText(formatMetres(g, step), 3, y + 4);
    }
    context.stroke(grid);

    // axis names over the tick labels
    context.fillStyle = '#fafafa';
    context.fillRect(w - 58, h - 17, 58, 17);
    context.fillStyle = '#555';
    context.fillText(`${labelH} (m) →`, w - 52, h - 5);
    context.fillText(`↑ ${labelV} (m)`, 8, 16);

    // scale bar
    const barMetres = niceStep(w / view.scale, 5);
    const barPixels = barMetres * view.scale;
    context.strokeStyle = '#333';
    context.lineWidth = 2;
    const bar = new Path2D();
    bar.moveTo(w - 16 - barPixels, 22);
    bar.lineTo(w - 16, 22);
    context.stroke(bar);
    context.fillStyle = '#333';
    context.fillText(
        `${formatMetres(barMetres, barMetres)} m`,
        w - 16 - barPixels,
        15,
    );
}

function drawPath(context: CanvasRenderingContext2D): void {
    const [horizontal, vertical] = axes.value;
    const { timestamps, count } = properties.trajectory;
    const start = timestamps[0] ?? 0;
    const span = duration.value || 1;

    context.lineWidth = 2;
    context.lineCap = 'round';
    context.lineJoin = 'round';

    const colorStep = (index: number): number =>
        Math.min(
            COLOR_STEPS - 1,
            Math.floor(
                (((timestamps[index] ?? 0) - start) / span) * COLOR_STEPS,
            ),
        );
    const pointOf = (index: number): [number, number] => [
        toScreenX(horizontal[index] ?? 0),
        toScreenY(vertical[index] ?? 0),
    ];

    // one path per colour step: stroking every segment on its own is slow
    // for files with hundreds of thousands of poses
    let index = 1;
    while (index < count) {
        const step = colorStep(index);
        const path = new Path2D();
        path.moveTo(...pointOf(index - 1));
        while (index < count && colorStep(index) === step) {
            path.lineTo(...pointOf(index));
            index++;
        }
        // join up with the next step
        if (index < count) path.lineTo(...pointOf(index));
        context.strokeStyle = rampColor(step / (COLOR_STEPS - 1));
        context.stroke(path);
    }
}

function drawMarkers(context: CanvasRenderingContext2D): void {
    const [horizontal, vertical] = axes.value;
    const last = properties.trajectory.count - 1;
    if (last < 0) return;

    context.lineWidth = 2;
    context.strokeStyle = '#fff';
    context.font = '12px Roboto, sans-serif';

    const startX = toScreenX(horizontal[0] ?? 0);
    const startY = toScreenY(vertical[0] ?? 0);
    const endX = toScreenX(horizontal[last] ?? 0);
    const endY = toScreenY(vertical[last] ?? 0);

    const startMarker = new Path2D();
    startMarker.arc(startX, startY, 6, 0, Math.PI * 2);
    context.fillStyle = '#1b5e20';
    context.fill(startMarker);
    context.stroke(startMarker);

    const endMarker = new Path2D();
    endMarker.rect(endX - 6, endY - 6, 12, 12);
    context.fillStyle = '#b71c1c';
    context.fill(endMarker);
    context.stroke(endMarker);

    context.fillStyle = '#333';
    context.fillText('start', startX + 9, startY + 4);
    context.fillText('end', endX + 9, endY + 4);

    const highlight = hovered.value?.index ?? properties.highlightIndex;
    if (highlight !== undefined && highlight <= last) {
        const marker = new Path2D();
        marker.arc(
            toScreenX(horizontal[highlight] ?? 0),
            toScreenY(vertical[highlight] ?? 0),
            6,
            0,
            Math.PI * 2,
        );
        context.fillStyle = '#ff6f00';
        context.fill(marker);
        context.stroke(marker);
    }
}

function draw(): void {
    const canvas = canvasReference.value;
    if (!canvas || width.value === 0) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(width.value * ratio);
    canvas.height = Math.round(height.value * ratio);
    const context = canvas.getContext('2d');
    if (!context) return;
    context.scale(ratio, ratio);
    context.fillStyle = '#fafafa';
    context.fillRect(0, 0, width.value, height.value);
    if (properties.trajectory.count === 0) return;
    drawGrid(context);
    drawPath(context);
    drawMarkers(context);
}

function nearestPose(px: number, py: number): number | undefined {
    const [horizontal, vertical] = axes.value;
    let best: number | undefined;
    let bestDistance = PICK_RADIUS * PICK_RADIUS;
    for (const [index, element] of horizontal.entries()) {
        const dx = toScreenX(element as number) - px;
        const dy = toScreenY(vertical[index] ?? 0) - py;
        const distance = dx * dx + dy * dy;
        if (distance < bestDistance) {
            bestDistance = distance;
            best = index;
        }
    }
    return best;
}

function pointerPosition(event: PointerEvent | WheelEvent): {
    x: number;
    y: number;
} {
    const rect = (event.target as HTMLElement).getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}

function onPointerDown(event: PointerEvent): void {
    // touch keeps scrolling the page, a tap picks a pose
    if (event.pointerType !== 'mouse') return;
    dragStart.value = pointerPosition(event);
    (event.target as HTMLElement).setPointerCapture(event.pointerId);
}

function onPointerMove(event: PointerEvent): void {
    const position = pointerPosition(event);
    if (dragStart.value) {
        view.centerH -= (position.x - dragStart.value.x) / view.scale;
        view.centerV += (position.y - dragStart.value.y) / view.scale;
        dragStart.value = position;
        hovered.value = undefined;
        draw();
        return;
    }
    showPose(position.x, position.y);
}

function onPointerUp(event: PointerEvent): void {
    if (event.pointerType !== 'mouse') {
        const position = pointerPosition(event);
        showPose(position.x, position.y);
    }
    dragStart.value = undefined;
}

function onPointerLeave(): void {
    if (dragStart.value) return;
    hovered.value = undefined;
    emit('hover');
    draw();
}

function showPose(px: number, py: number): void {
    const index = nearestPose(px, py);
    if (index === undefined) {
        if (hovered.value !== undefined) {
            hovered.value = undefined;
            emit('hover');
            draw();
        }
        return;
    }
    const { timestamps, x, y, z } = properties.trajectory;
    hovered.value = {
        index,
        time: (timestamps[index] ?? 0) - (timestamps[0] ?? 0),
        x: x[index] ?? 0,
        y: y[index] ?? 0,
        z: z[index] ?? 0,
        speed: properties.speeds[index] ?? 0,
        left: px,
        top: py,
    };
    emit('hover', index);
    draw();
}

function onWheel(event: WheelEvent): void {
    const position = pointerPosition(event);
    const factor = event.deltaY < 0 ? 1.2 : 1 / 1.2;
    const offsetX = position.x - width.value / 2;
    const offsetY = position.y - height.value / 2;
    // keep the point under the cursor in place
    const anchorH = view.centerH + offsetX / view.scale;
    const anchorV = view.centerV - offsetY / view.scale;
    view.scale *= factor;
    view.centerH = anchorH - offsetX / view.scale;
    view.centerV = anchorV + offsetY / view.scale;
    draw();
}

const tooltipStyle = computed(() => {
    const tip = hovered.value;
    if (!tip) return {};
    const flip = tip.left > width.value - 240;
    return {
        left: `${String(flip ? tip.left - 236 : tip.left + 14)}px`,
        top: `${String(Math.min(tip.top + 14, height.value - 52))}px`,
    };
});

const formatSeconds = (seconds: number): string => `${seconds.toFixed(2)} s`;

let observer: ResizeObserver | undefined;

onMounted(() => {
    const container = containerReference.value;
    if (!container) return;
    width.value = container.clientWidth;
    fit();
    observer = new ResizeObserver(() => {
        if (container.clientWidth === width.value) return;
        width.value = container.clientWidth;
        fit();
    });
    observer.observe(container);
});

onBeforeUnmount(() => observer?.disconnect());

watch([plane, () => properties.trajectory], () => {
    hovered.value = undefined;
    fit();
});
watch(
    () => properties.highlightIndex,
    () => {
        draw();
    },
);
// the canvas is resized with the container, which clears it
watch(height, () => requestAnimationFrame(fit));
</script>

<style scoped>
.plot-container {
    background: #fafafa;
    border: 1px solid #e0e0e0;
    overflow: hidden;
}

.plot-canvas {
    display: block;
    width: 100%;
    height: 100%;
    cursor: crosshair;
    touch-action: pan-y;
}

.plot-canvas.dragging {
    cursor: grabbing;
}

.plot-tooltip {
    position: absolute;
    pointer-events: none;
    background: #263238;
    color: #fff;
    font-size: 12px;
    padding: 5px 8px;
    border-radius: 4px;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
    z-index: 1;
}

.plane-toggle {
    border: 1px solid #cfd8dc;
}

.legend {
    font-size: 12px;
    color: #666;
}

.legend__start,
.legend__end {
    display: inline-block;
    width: 9px;
    height: 9px;
    margin-right: 4px;
    background: #1b5e20;
    border-radius: 50%;
}

.legend__end {
    background: #b71c1c;
    border-radius: 1px;
}

.legend__ramp {
    display: inline-block;
    width: 72px;
    height: 8px;
    border-radius: 4px;
    background: linear-gradient(90deg, rgb(158 202 225), rgb(8 48 107));
}
</style>
