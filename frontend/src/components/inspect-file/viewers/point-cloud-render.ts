/**
 * Parsing and top-down rendering for `sensor_msgs/PointCloud2` previews.
 *
 * Colors are scaled to the 2nd–98th percentile of the chosen value, and the
 * view is fitted to the 97th percentile of the horizontal distance: a single
 * outlier (a reflection 9 m up, a point 300 m away) no longer squeezes every
 * other point into one end of the color scale or into the middle of the view.
 */

export type ColorMode = 'height' | 'intensity' | 'range';
export type CanvasTheme = 'light' | 'dark';

export interface ParsedCloud {
    x: Float32Array;
    y: Float32Array;
    z: Float32Array;
    /** Absent when the cloud has no `intensity` field. */
    intensity: Float32Array | undefined;
    count: number;
}

export interface ViewState {
    zoom: number;
    panX: number;
    panY: number;
}

export interface ColorScale {
    low: number;
    high: number;
    /** CSS gradient for the legend. */
    gradient: string;
    label: string;
    format: (value: number) => string;
}

interface PointField {
    name: string;
    offset: number;
    datatype: number;
}

type Rgb = [number, number, number];

/* eslint-disable @typescript-eslint/naming-convention -- keys are PointField datatypes, names are ROS message fields */
const FIELD_READERS: Record<
    number,
    (view: DataView, offset: number, little: boolean) => number
> = {
    1: (v, o) => v.getInt8(o),
    2: (v, o) => v.getUint8(o),
    3: (v, o, l) => v.getInt16(o, l),
    4: (v, o, l) => v.getUint16(o, l),
    5: (v, o, l) => v.getInt32(o, l),
    6: (v, o, l) => v.getUint32(o, l),
    7: (v, o, l) => v.getFloat32(o, l),
    8: (v, o, l) => v.getFloat64(o, l),
};

function fieldReader(
    fields: PointField[],
    name: string,
): ((view: DataView, base: number, little: boolean) => number) | undefined {
    const field = fields.find((f) => f.name === name);
    if (!field) return undefined;
    const read = FIELD_READERS[field.datatype];
    if (!read) return undefined;
    return (view, base, little) => read(view, base + field.offset, little);
}

export function parsePointCloud(message: {
    fields?: PointField[];
    data?: Uint8Array | number[];
    point_step?: number;
    width?: number;
    height?: number;
    is_bigendian?: boolean;
}): ParsedCloud {
    /* eslint-enable @typescript-eslint/naming-convention */
    const fields = message.fields;
    if (!Array.isArray(fields)) {
        throw new TypeError('Message has no "fields" array');
    }
    const readX = fieldReader(fields, 'x');
    const readY = fieldReader(fields, 'y');
    const readZ = fieldReader(fields, 'z');
    const readIntensity =
        fieldReader(fields, 'intensity') ?? fieldReader(fields, 'i');
    if (!readX || !readY) {
        throw new Error('PointCloud2 has no x or y field');
    }

    const raw = message.data ?? [];
    const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    const step = message.point_step ?? 0;
    const little = !message.is_bigendian;
    const total = Math.min(
        (message.width ?? 0) * (message.height ?? 0),
        step > 0 ? Math.floor(bytes.length / step) : 0,
    );

    const x = new Float32Array(total);
    const y = new Float32Array(total);
    const z = new Float32Array(total);
    const intensity = readIntensity ? new Float32Array(total) : undefined;

    let count = 0;
    for (let index = 0; index < total; index++) {
        const base = index * step;
        const px = readX(view, base, little);
        const py = readY(view, base, little);
        const pz = readZ ? readZ(view, base, little) : 0;
        if (
            !Number.isFinite(px) ||
            !Number.isFinite(py) ||
            !Number.isFinite(pz)
        ) {
            continue;
        }
        x[count] = px;
        y[count] = py;
        z[count] = pz;
        if (intensity && readIntensity) {
            intensity[count] = readIntensity(view, base, little);
        }
        count++;
    }

    return {
        x: x.subarray(0, count),
        y: y.subarray(0, count),
        z: z.subarray(0, count),
        intensity: intensity?.subarray(0, count),
        count,
    };
}

/** Percentile of the finite values; NaN readings (no return) are skipped. */
function percentile(values: Float32Array, p: number): number {
    const sorted = values.filter((v) => Number.isFinite(v)).toSorted();
    if (sorted.length === 0) return 0;
    return sorted[Math.floor(p * (sorted.length - 1))] ?? 0;
}

// --- Color maps ---

/** Google's polynomial approximation of Turbo. */
function turbo(t: number): Rgb {
    const r =
        34.61 +
        t *
            (1172.33 -
                t *
                    (10_793.56 -
                        t * (33_300.12 - t * (38_394.49 - t * 14_825.05))));
    const g =
        23.31 +
        t *
            (557.33 +
                t * (1225.33 - t * (3574.96 - t * (1073.77 + t * 707.56))));
    const b =
        27.2 +
        t *
            (3211.1 -
                t * (15_327.97 - t * (27_814 - t * (22_569.18 - t * 6838.66))));
    return [r, g, b].map((v) =>
        Math.round(Math.max(0, Math.min(255, v))),
    ) as Rgb;
}

function ramp(stops: Rgb[], t: number): Rgb {
    const scaled = t * (stops.length - 1);
    const index = Math.min(stops.length - 2, Math.floor(scaled));
    const f = scaled - index;
    const from = stops[index] ?? stops[0] ?? [0, 0, 0];
    const to = stops[index + 1] ?? from;
    return from.map((v, k) => Math.round(v + ((to[k] ?? v) - v) * f)) as Rgb;
}

const VIRIDIS: Rgb[] = [
    [68, 1, 84],
    [59, 82, 139],
    [33, 145, 140],
    [94, 201, 98],
    [253, 231, 37],
];
const INTENSITY_LIGHT: Rgb[] = [
    [190, 195, 205],
    [120, 130, 150],
    [40, 90, 200],
    [220, 60, 40],
];
const INTENSITY_DARK: Rgb[] = [
    [70, 78, 92],
    [140, 155, 180],
    [235, 200, 60],
    [235, 70, 35],
];

function colorAt(mode: ColorMode, theme: CanvasTheme, t: number): Rgb {
    const clamped = Math.min(1, Math.max(0, t));
    if (mode === 'intensity') {
        return ramp(
            theme === 'light' ? INTENSITY_LIGHT : INTENSITY_DARK,
            clamped,
        );
    }
    // Viridis' yellow end fades on white, Turbo's dark end on black.
    return theme === 'light'
        ? ramp(VIRIDIS, 0.85 * clamped)
        : turbo(0.13 + 0.87 * clamped);
}

// --- Colors of the canvas itself ---

export const CANVAS_COLORS: Record<
    CanvasTheme,
    {
        background: string;
        grid: string;
        ring: string;
        text: string;
        origin: string;
    }
> = {
    light: {
        background: '#fafafa',
        grid: 'rgba(0, 0, 0, 0.06)',
        ring: 'rgba(0, 0, 0, 0.14)',
        text: '#616161',
        origin: '#111111',
    },
    dark: {
        background: '#0e1014',
        grid: 'rgba(255, 255, 255, 0.07)',
        ring: 'rgba(255, 255, 255, 0.16)',
        text: '#9aa0a6',
        origin: '#ffffff',
    },
};

// --- Values and scales ---

/** Values to color by and their bounds. Depends only on the cloud and mode. */
export interface ColorValues {
    mode: ColorMode;
    values: Float32Array;
    low: number;
    high: number;
}

export function colorValues(cloud: ParsedCloud, mode: ColorMode): ColorValues {
    const values = valuesFor(cloud, mode);
    const low = percentile(values, 0.02);
    let high = percentile(values, mode === 'intensity' ? 0.995 : 0.98);
    if (high <= low) high = low + 1;
    return { mode, values, low, high };
}

function valuesFor(cloud: ParsedCloud, mode: ColorMode): Float32Array {
    if (mode === 'height') return cloud.z;
    if (mode === 'intensity' && cloud.intensity) {
        // Intensity is usually long-tailed: a few retro-reflectors at the top.
        return cloud.intensity.map((v) => Math.log1p(Math.max(0, v)));
    }
    const range = new Float32Array(cloud.count);
    for (let index = 0; index < cloud.count; index++) {
        range[index] = Math.hypot(
            cloud.x[index] ?? 0,
            cloud.y[index] ?? 0,
            cloud.z[index] ?? 0,
        );
    }
    return range;
}

export function colorScale(
    { mode, low, high }: ColorValues,
    theme: CanvasTheme,
): ColorScale {
    const stops: string[] = [];
    for (let index = 0; index <= 10; index++) {
        stops.push(`rgb(${colorAt(mode, theme, index / 10).join(',')})`);
    }

    return {
        low,
        high,
        gradient: `linear-gradient(90deg, ${stops.join(', ')})`,
        label: { height: 'Height (z)', intensity: 'Intensity', range: 'Range' }[
            mode
        ],
        format:
            mode === 'intensity'
                ? (v): string => String(Math.round(Math.expm1(v)))
                : formatMetresValue,
    };
}

function formatMetresValue(value: number): string {
    return `${value.toFixed(1)} m`;
}

/** A 1-2-5 step close to `value`. */
function niceStep(value: number): number {
    const exponent = Math.floor(Math.log10(value));
    const base = 10 ** exponent;
    const fraction = value / base;
    if (fraction < 1.5) return base;
    if (fraction < 3.5) return 2 * base;
    if (fraction < 7.5) return 5 * base;
    return 10 * base;
}

export interface Frame {
    centerX: number;
    centerY: number;
    /** Half the shown extent along x (up on screen) and y (left), in metres. */
    extentX: number;
    extentY: number;
}

/**
 * Where to center the view and how far to show. Sensor-frame clouds are
 * centered on the sensor; clouds in a map frame, far from the origin, on
 * their median.
 */
export function fitFrame(cloud: ParsedCloud): Frame {
    const lowX = percentile(cloud.x, 0.02);
    const highX = percentile(cloud.x, 0.98);
    const lowY = percentile(cloud.y, 0.02);
    const highY = percentile(cloud.y, 0.98);
    const originInside = lowX <= 0 && highX >= 0 && lowY <= 0 && highY >= 0;
    const centerX = originInside ? 0 : percentile(cloud.x, 0.5);
    const centerY = originInside ? 0 : percentile(cloud.y, 0.5);

    // Per axis, because x runs along the short side of a wide canvas.
    const offsetX = cloud.x.map((x) => Math.abs(x - centerX));
    const offsetY = cloud.y.map((y) => Math.abs(y - centerY));
    return {
        centerX,
        centerY,
        extentX: Math.max(1, percentile(offsetX, 0.98)),
        extentY: Math.max(1, percentile(offsetY, 0.98)),
    };
}

export interface RenderResult {
    scale: ColorScale;
    /** Length of the scale bar in metres and in CSS pixels. */
    scaleBar: { metres: number; pixels: number };
}

const COLOR_BUCKETS = 64;

/** At most this many grid lines or rings per direction. */
const MAX_STEPS = 400;

/**
 * Multiples of `step` between `from` and `to`. Iterates by count, not by
 * adding to a large number, so it always terminates and stays bounded.
 */
function visibleSteps(from: number, to: number, step: number): number[] {
    if (!(step > 0) || !Number.isFinite(from) || !Number.isFinite(to)) {
        return [];
    }
    const first = Math.ceil(from / step);
    const count = Math.floor(to / step) - first + 1;
    if (!Number.isFinite(count) || count <= 0) return [];
    return Array.from(
        { length: Math.min(count, MAX_STEPS) },
        (_, index) => (first + index) * step,
    );
}

/**
 * Grid and range rings around the sensor origin, sized to what is visible.
 * The origin can sit off-center when the cloud is in a map frame. Returns
 * the grid step in metres.
 */
function drawGridAndRings(
    context: CanvasRenderingContext2D,
    width: number,
    height: number,
    ox: number,
    oy: number,
    pixelsPerMetre: number,
    colors: (typeof CANVAS_COLORS)[CanvasTheme],
): number {
    const visibleMetres = Math.min(width, height) / pixelsPerMetre;
    const ringStep = niceStep(visibleMetres / 6);
    const gridStep = ringStep / 2;

    // Only the visible lines and rings, counted from the canvas rather than
    // from the origin: a cloud far from its frame origin (map frames, or
    // corrupt coordinates around 1e20) must not loop over off-screen lines.
    const gridPixels = gridStep * pixelsPerMetre;
    context.lineWidth = 1;
    context.strokeStyle = colors.grid;
    context.beginPath();
    for (const offset of visibleSteps(-ox, width - ox, gridPixels)) {
        context.moveTo(ox + offset, 0);
        context.lineTo(ox + offset, height);
    }
    for (const offset of visibleSteps(-oy, height - oy, gridPixels)) {
        context.moveTo(0, oy + offset);
        context.lineTo(width, oy + offset);
    }
    context.stroke();

    // Nearest and farthest canvas point from the origin, in pixels.
    const nearX = Math.max(0, -ox, ox - width);
    const nearY = Math.max(0, -oy, oy - height);
    const near = Math.hypot(nearX, nearY);
    const far = Math.hypot(
        Math.max(Math.abs(ox), Math.abs(width - ox)),
        Math.max(Math.abs(oy), Math.abs(height - oy)),
    );
    const ringPixels = ringStep * pixelsPerMetre;
    // From far away, the rings are straight lines and canvases draw huge
    // arcs badly. The grid alone is enough there.
    if (near > 100 * Math.max(width, height)) return gridStep;
    context.strokeStyle = colors.ring;
    context.fillStyle = colors.text;
    context.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    for (const r of visibleSteps(Math.max(near, ringPixels), far, ringPixels)) {
        context.beginPath();
        context.arc(ox, oy, r, 0, 2 * Math.PI);
        context.stroke();
        const label = Math.round(r / ringPixels) * ringStep;
        context.fillText(`${String(label)} m`, ox + 4, oy - r - 3);
    }

    return gridStep;
}

/**
 * Draws the cloud top-down: x forward points up, y left points left, as seen
 * from above. `context` must already be scaled to CSS pixels.
 */
export function renderTopDown(
    context: CanvasRenderingContext2D,
    width: number,
    height: number,
    cloud: ParsedCloud,
    frame: Frame,
    coloring: ColorValues,
    theme: CanvasTheme,
    view: ViewState,
): RenderResult {
    const colors = CANVAS_COLORS[theme];
    const { mode, values } = coloring;
    const scale = colorScale(coloring, theme);

    const pixelsPerMetre =
        Math.min(height / 2 / frame.extentX, width / 2 / frame.extentY) *
        0.95 *
        view.zoom;
    const cx = width / 2 + view.panX;
    const cy = height / 2 + view.panY;
    const toScreenX = (_x: number, y: number): number =>
        cx - (y - frame.centerY) * pixelsPerMetre;
    const toScreenY = (x: number): number =>
        cy - (x - frame.centerX) * pixelsPerMetre;

    context.fillStyle = colors.background;
    context.fillRect(0, 0, width, height);

    const ox = toScreenX(0, 0);
    const oy = toScreenY(0);
    const gridStep = drawGridAndRings(
        context,
        width,
        height,
        ox,
        oy,
        pixelsPerMetre,
        colors,
    );

    // Points, in color buckets from low to high so high values end on top.
    const buckets: number[][] = Array.from({ length: COLOR_BUCKETS }, () => []);
    const span = scale.high - scale.low;
    for (let index = 0; index < cloud.count; index++) {
        const value = values[index] ?? NaN;
        // A point without a reading gets the lowest color instead of none.
        const t = Number.isFinite(value) ? (value - scale.low) / span : 0;
        const bucket = Math.min(
            COLOR_BUCKETS - 1,
            Math.max(0, Math.floor(t * COLOR_BUCKETS)),
        );
        buckets[bucket]?.push(index);
    }
    const size = Math.min(
        3,
        Math.max(1.4, 1.2 + 0.25 * Math.log2(view.zoom + 1)),
    );
    for (const [bucket, indices] of buckets.entries()) {
        if (indices.length === 0) continue;
        const color = colorAt(mode, theme, (bucket + 0.5) / COLOR_BUCKETS);
        context.fillStyle = `rgb(${color.join(',')})`;
        context.beginPath();
        for (const index of indices) {
            const px = toScreenX(cloud.x[index] ?? 0, cloud.y[index] ?? 0);
            const py = toScreenY(cloud.x[index] ?? 0);
            if (
                px < -size ||
                px > width + size ||
                py < -size ||
                py > height + size
            )
                continue;
            context.rect(px - size / 2, py - size / 2, size, size);
        }
        context.fill();
    }

    // Sensor origin with x (red, forward) and y (green, left) axes.
    context.lineWidth = 2;
    context.strokeStyle = '#e53935';
    context.beginPath();
    context.moveTo(ox, oy);
    context.lineTo(ox, oy - 22);
    context.stroke();
    context.strokeStyle = '#43a047';
    context.beginPath();
    context.moveTo(ox, oy);
    context.lineTo(ox - 22, oy);
    context.stroke();
    context.fillStyle = colors.origin;
    context.beginPath();
    context.arc(ox, oy, 3, 0, 2 * Math.PI);
    context.fill();

    return {
        scale,
        scaleBar: { metres: gridStep, pixels: gridStep * pixelsPerMetre },
    };
}
