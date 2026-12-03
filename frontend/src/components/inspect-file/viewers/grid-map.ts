/**
 * Reading `grid_map_msgs/GridMap` layers into images.
 *
 * Each layer is a `Float32MultiArray` holding an Eigen matrix: by default
 * column-major (`dim[0]` is `column_index`), sometimes row-major. Matrix row
 * `i` runs along the map's x axis, column `j` along y, and cell (0, 0) is the
 * corner at the largest x and y. Drawn with row `i` as image row and column
 * `j` as image column, x points up and y left: the usual top-down view.
 *
 * The matrix is a circular buffer. Cell (i, j) of the map sits at buffer
 * cell ((i + outer_start_index) % rows, (j + inner_start_index) % cols), as
 * `grid_map_ros` writes `getStartIndex()(0)` to `outer_start_index`.
 */

interface MultiArrayDimension {
    label?: string;
    size?: number;
}

export interface GridMapLayer {
    layout?: { dim?: MultiArrayDimension[]; data_offset?: number };
    data?: ArrayLike<number>;
}

export interface LayerImage {
    rows: number;
    cols: number;
    /** RGBA, `rows` × `cols`, unknown cells transparent. */
    pixels: Uint8ClampedArray;
    /** Range of the known cells, null if there are none. */
    min: number | null;
    max: number | null;
    /** Share of cells with a finite value. */
    known: number;
}

/** Largest side the preview draws; bigger maps are sampled down. */
export const MAX_IMAGE_SIDE = 1024;

/** Matrix size and storage order of a layer, from its layout. */
export function layerShape(
    layer: GridMapLayer,
): { rows: number; cols: number; columnMajor: boolean } | null {
    const dims = layer.layout?.dim ?? [];
    if (dims.length !== 2) return null;
    const [outer, inner] = dims as [MultiArrayDimension, MultiArrayDimension];
    const columnMajor = outer.label !== 'row_index';
    const outerSize = outer.size ?? 0;
    const innerSize = inner.size ?? 0;
    if (outerSize === 0 || innerSize === 0) return null;
    return columnMajor
        ? { rows: innerSize, cols: outerSize, columnMajor }
        : { rows: outerSize, cols: innerSize, columnMajor };
}

export function layerImage(
    layer: GridMapLayer,
    outerStart = 0,
    innerStart = 0,
): LayerImage | null {
    const shape = layerShape(layer);
    const data = layer.data;
    if (!shape || !data) return null;
    const { rows, cols, columnMajor } = shape;
    const offset = layer.layout?.data_offset ?? 0;
    if (data.length < offset + rows * cols) return null;

    const step = Math.max(1, Math.ceil(Math.max(rows, cols) / MAX_IMAGE_SIDE));
    const outRows = Math.ceil(rows / step);
    const outCols = Math.ceil(cols / step);

    const sample = sampleCells(data, {
        rows,
        cols,
        columnMajor,
        offset,
        step,
        outRows,
        outCols,
        outerStart,
        innerStart,
    });
    const { min, max, known } = sample;
    return {
        rows: outRows,
        cols: outCols,
        pixels: colorize(sample.values, min, max),
        min: known > 0 ? min : null,
        max: known > 0 ? max : null,
        known: known / sample.values.length,
    };
}

interface Sampling {
    rows: number;
    cols: number;
    columnMajor: boolean;
    offset: number;
    step: number;
    outRows: number;
    outCols: number;
    outerStart: number;
    innerStart: number;
}

/** Every `step`-th cell in map order, with the range of the known ones. */
function sampleCells(
    data: ArrayLike<number>,
    s: Sampling,
): { values: Float32Array; min: number; max: number; known: number } {
    const values = new Float32Array(s.outRows * s.outCols);
    let min = Infinity;
    let max = -Infinity;
    let known = 0;
    for (let r = 0; r < s.outRows; r++) {
        const row = (r * s.step + s.outerStart) % s.rows;
        for (let c = 0; c < s.outCols; c++) {
            const col = (c * s.step + s.innerStart) % s.cols;
            const cell = s.columnMajor
                ? col * s.rows + row
                : row * s.cols + col;
            const value = data[s.offset + cell] ?? NaN;
            values[r * s.outCols + c] = value;
            if (Number.isFinite(value)) {
                known++;
                if (value < min) min = value;
                if (value > max) max = value;
            }
        }
    }
    return { values, min, max, known };
}

/** RGBA through the turbo scale from `min` to `max`, unknown transparent. */
function colorize(
    values: Float32Array,
    min: number,
    max: number,
): Uint8ClampedArray {
    const pixels = new Uint8ClampedArray(values.length * 4);
    const range = max - min || 1;
    for (const [index, value] of values.entries()) {
        if (!Number.isFinite(value)) continue;
        const color = Math.round(((value - min) / range) * 255) * 3;
        pixels[index * 4] = TURBO[color] ?? 0;
        pixels[index * 4 + 1] = TURBO[color + 1] ?? 0;
        pixels[index * 4 + 2] = TURBO[color + 2] ?? 0;
        pixels[index * 4 + 3] = 255;
    }
    return pixels;
}

/**
 * Turbo (Mikhail, Google 2019) as 256 RGB triplets, from its polynomial
 * approximation.
 */
const TURBO = ((): Uint8Array => {
    const table = new Uint8Array(256 * 3);
    const channel = (t: number, c: number[]): number =>
        c.reduceRight((sum, coefficient) => sum * t + coefficient, 0);
    for (let index = 0; index < 256; index++) {
        const t = index / 255;
        table[index * 3] = clampByte(
            channel(
                t,
                [0.1357, 4.6154, -42.6603, 132.1311, -152.9424, 59.2864],
            ),
        );
        table[index * 3 + 1] = clampByte(
            channel(t, [0.0914, 2.1942, 4.843, -14.185, 4.2773, 2.8296]),
        );
        table[index * 3 + 2] = clampByte(
            channel(t, [0.1067, 12.6419, -60.582, 110.3628, -89.9031, 27.3482]),
        );
    }
    return table;
})();

function clampByte(value: number): number {
    return Math.round(Math.min(1, Math.max(0, value)) * 255);
}

/** The colour scale as a CSS gradient, for the legend. */
export const TURBO_GRADIENT = `linear-gradient(90deg, ${Array.from(
    { length: 9 },
    (_, stop) => {
        const index = Math.round((stop / 8) * 255) * 3;
        return `rgb(${String(TURBO[index])}, ${String(TURBO[index + 1])}, ${String(TURBO[index + 2])})`;
    },
).join(', ')})`;

/** A value for the legend, with as many digits as the range needs. */
export function formatValue(value: number, min: number, max: number): string {
    const span = Math.abs(max - min) || Math.abs(value) || 1;
    const digits = Math.min(6, Math.max(0, 2 - Math.floor(Math.log10(span))));
    return value.toFixed(digits).replace(/^-/, '−');
}
