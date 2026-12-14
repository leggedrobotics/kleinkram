export interface LogMessage {
    logTime: bigint;
    /**
     * Position of the message within its topic, counted from 0, when the
     * reader knows it exactly.
     */
    index?: number | undefined;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    data: any;
}

export interface ReadOptions {
    /** Keep only every n-th message of the topic (1 = keep all). */
    stride?: number;
    /**
     * Read the file's chunks coarse-to-fine (first, last, middle, quarters,
     * ...) instead of front-to-back, so that a preview covering the whole
     * recording appears after the first few chunks and refines as more data
     * streams in. Messages are then emitted out of time order.
     */
    progressive?: boolean;
    /**
     * Messages for which this returns true are skipped before decoding.
     * Used when refining an already loaded sampled topic, so that frames
     * that are in memory already are not decoded a second time. `index` is
     * the message's position in the topic, where the reader knows it.
     */
    skip?: (logTime: bigint, index?: number) => boolean;
    /**
     * Total number of messages of the topic in the file, if known. Lets
     * progressive reading sample uniformly across chunks even when a chunk
     * holds only one message of the topic (typical for images).
     */
    totalMessages?: number;
    /**
     * Read only the messages with `start <= logTime < end`, in time order,
     * fetching only the chunks that overlap that range. Used to fill in every
     * frame just ahead of the playhead while an image sequence plays.
     */
    window?: { start: bigint; end: bigint };
    /**
     * Read only the messages at positions `start <= index < end` of the
     * topic, in time order, fetching only the chunks that hold them. Used by
     * previews that load the part of a topic on screen. Positions follow
     * `TopicIndex`, so they are only exact where that is.
     */
    indexRange?: { start: number; end: number };
}

/**
 * Where a topic's messages lie in the file, chunk by chunk, read from the
 * index alone: the messages at positions `first[i] <= index < next[i]` were
 * logged between `start[i]` and `end[i]` (inclusive, nanoseconds). Chunks
 * are in file order, which recorders write in time order.
 */
export interface TopicIndex {
    start: BigInt64Array;
    end: BigInt64Array;
    first: Float64Array;
    next: Float64Array;
    /**
     * Whether the positions are counted from the index. Otherwise they are
     * spread evenly over the chunks, and only the chunk times are reliable.
     */
    exact: boolean;
}

/** The typed arrays of a topic index, to transfer it between threads. */
export const topicIndexBuffers = (index: TopicIndex): ArrayBuffer[] => [
    index.start.buffer as ArrayBuffer,
    index.end.buffer as ArrayBuffer,
    index.first.buffer as ArrayBuffer,
    index.next.buffer as ArrayBuffer,
];

/** A topic index from its chunks, in file order. */
export function topicIndexOf(
    chunks: { start: bigint; end: bigint; first: number; next: number }[],
    exact: boolean,
): TopicIndex {
    return {
        start: BigInt64Array.from(chunks, (chunk) => chunk.start),
        end: BigInt64Array.from(chunks, (chunk) => chunk.end),
        first: Float64Array.from(chunks, (chunk) => chunk.first),
        next: Float64Array.from(chunks, (chunk) => chunk.next),
        exact,
    };
}

/**
 * Hands the thread back to the event loop for one task.
 *
 * `await`ing a plain value only queues a microtask, and microtasks are
 * drained before anything else runs. A decode loop built from those never
 * releases its thread: on the main thread the page cannot paint, and in the
 * preview worker the cancel message for the very read it is running waits
 * until the read is done. A `MessageChannel` message is a real task, and
 * unlike `setTimeout(0)` it is not clamped to 4ms once the loop nests, so
 * yielding stays cheap.
 */
const yieldToEventLoop = (): Promise<void> => {
    const scheduling = (
        globalThis as {
            scheduler?: { yield?: () => Promise<void> };
        }
    ).scheduler;
    if (scheduling?.yield) return scheduling.yield();
    return new Promise((resolve) => {
        const channel = new MessageChannel();
        channel.port1.addEventListener('message', () => {
            channel.port1.close();
            resolve();
        });
        channel.port1.start();
        channel.port2.postMessage(undefined);
    });
};

/** How long a decode loop may hold its thread between two yields. */
const BUDGET_MS = 8;

/**
 * Time budget for a decode loop. Call `yieldIfNeeded()` once per decoded
 * message: it is a clock read in the common case and only gives up the
 * thread once the budget is spent, so cancellations and batch flushes get
 * through while a topic loads.
 */
export class YieldBudget {
    private deadline = performance.now() + BUDGET_MS;

    async yieldIfNeeded(): Promise<void> {
        if (performance.now() < this.deadline) return;
        await yieldToEventLoop();
        this.deadline = performance.now() + BUDGET_MS;
    }
}

/**
 * Where a read puts its messages: handed to `onMessage` as they are decoded,
 * or -- without a callback -- collected and returned at the end.
 *
 * Not both. The preview streams every message to the UI, and keeping a
 * second reference in the reader would hold each decoded message, and the
 * whole decompressed chunk its byte arrays point into, until the read ends.
 */
export class MessageSink {
    readonly collected: LogMessage[] = [];
    private count = 0;

    constructor(private readonly onMessage?: (message: LogMessage) => void) {}

    get length(): number {
        return this.count;
    }

    push(message: LogMessage): void {
        this.count++;
        if (this.onMessage) this.onMessage(message);
        else this.collected.push(message);
    }
}

/**
 * What a sampled read of one topic downloads, per chunk it may touch:
 * chunk `i` holds the topic's messages `first[i]` up to (excluding)
 * `next[i]`, by their position in the whole topic, and costs `bytes[i]`.
 *
 * Built once from the file's index, so the main thread can price any stride
 * without asking the worker.
 */
export interface SampleCostModel {
    first: Float64Array;
    next: Float64Array;
    bytes: Float64Array;
}

/**
 * Bytes a read keeping every `stride`-th message downloads: the chunks that
 * hold at least one kept message, each in full.
 */
export function sampleCostOf(model: SampleCostModel, stride: number): number {
    const keepEvery = Math.max(1, Math.floor(stride));
    let total = 0;
    for (let index = 0; index < model.bytes.length; index++) {
        const first = model.first[index] ?? 0;
        const next = model.next[index] ?? 0;
        const firstSample = Math.ceil(first / keepEvery) * keepEvery;
        if (firstSample < next) total += model.bytes[index] ?? 0;
    }
    return total;
}

/** Builds a `SampleCostModel` from its chunks. */
export function sampleCostModel(
    chunks: { first: number; next: number; bytes: number }[],
): SampleCostModel {
    return {
        first: Float64Array.from(chunks, (chunk) => chunk.first),
        next: Float64Array.from(chunks, (chunk) => chunk.next),
        bytes: Float64Array.from(chunks, (chunk) => chunk.bytes),
    };
}

/**
 * Returns the indices 0..count-1 in a coarse-to-fine order: the two ends
 * first, then the middle, then the quarter points, and so on. Reading
 * chunks in this order makes partial data cover the whole time range.
 */
export const coarseToFineOrder = (count: number): number[] => {
    if (count <= 0) return [];
    if (count === 1) return [0];
    const order: number[] = [0, count - 1];
    const taken = new Set(order);
    // Breadth-first bisection of the remaining intervals
    const queue: [number, number][] = [[0, count - 1]];
    while (queue.length > 0) {
        const interval = queue.shift();
        if (!interval) break;
        const [low, high] = interval;
        if (high - low < 2) continue;
        const mid = Math.floor((low + high) / 2);
        if (!taken.has(mid)) {
            taken.add(mid);
            order.push(mid);
        }
        queue.push([low, mid], [mid, high]);
    }
    return order;
};

/** Bytes of the file read so far while it opens, and its size. */
export type OpenProgress = (loaded: number, total: number) => void;

/**
 * Definitions for common message types, for `.db3` files that do not carry
 * their own (rosbag2 before Iron wrote none). Keys are ROS 2 type names.
 */
/* eslint-disable @typescript-eslint/naming-convention -- keys are ROS type names */
export const STANDARD_ROS2_DEFINITIONS: Record<string, string> = {
    'sensor_msgs/msg/Image': `
std_msgs/Header header
uint32 height
uint32 width
string encoding
uint8 is_bigendian
uint32 step
uint8[] data

================================================================================
MSG: std_msgs/Header
builtin_interfaces/Time stamp
string frame_id

================================================================================
MSG: builtin_interfaces/Time
int32 sec
uint32 nanosec
`,
    'sensor_msgs/msg/CompressedImage': `
std_msgs/Header header
string format
uint8[] data

================================================================================
MSG: std_msgs/Header
builtin_interfaces/Time stamp
string frame_id

================================================================================
MSG: builtin_interfaces/Time
int32 sec
uint32 nanosec
`,
    'sensor_msgs/msg/PointCloud2': `
std_msgs/Header header
uint32 height
uint32 width
PointField[] fields
bool is_bigendian
uint32 point_step
uint32 row_step
uint8[] data
bool is_dense

================================================================================
MSG: std_msgs/Header
builtin_interfaces/Time stamp
string frame_id

================================================================================
MSG: builtin_interfaces/Time
int32 sec
uint32 nanosec

================================================================================
MSG: sensor_msgs/PointField
uint8 INT8=1
uint8 UINT8=2
uint8 INT16=3
uint8 UINT16=4
uint8 INT32=5
uint8 UINT32=6
uint8 FLOAT32=7
uint8 FLOAT64=8
string name
uint32 offset
uint8 datatype
uint32 count
`,
    'grid_map_msgs/msg/GridMap': `
std_msgs/Header header
grid_map_msgs/GridMapInfo info
string[] layers
string[] basic_layers
std_msgs/Float32MultiArray[] data
uint16 outer_start_index
uint16 inner_start_index

================================================================================
MSG: std_msgs/Header
builtin_interfaces/Time stamp
string frame_id

================================================================================
MSG: builtin_interfaces/Time
int32 sec
uint32 nanosec

================================================================================
MSG: grid_map_msgs/GridMapInfo
float64 resolution
float64 length_x
float64 length_y
geometry_msgs/Pose pose

================================================================================
MSG: geometry_msgs/Pose
Point position
Quaternion orientation

================================================================================
MSG: geometry_msgs/Point
float64 x
float64 y
float64 z

================================================================================
MSG: geometry_msgs/Quaternion
float64 x
float64 y
float64 z
float64 w

================================================================================
MSG: std_msgs/Float32MultiArray
MultiArrayLayout layout
float32[] data

================================================================================
MSG: std_msgs/MultiArrayLayout
MultiArrayDimension[] dim
uint32 data_offset

================================================================================
MSG: std_msgs/MultiArrayDimension
string label
uint32 size
uint32 stride
`,
};
/* eslint-enable @typescript-eslint/naming-convention */
