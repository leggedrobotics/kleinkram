import type { TimeSpan } from '@kleinkram/shared';
import type { TopicIndex } from 'src/services/decoding-strategies/utilities';

/**
 * What a preview knows about a whole topic before loading any of it: how
 * many messages it has, where they lie in the recording and which chunks
 * hold them. Previews place loaded messages on it and ask for the rest.
 */
export interface TopicTimeline {
    /** Messages of the topic in the file. */
    total: number;
    /**
     * Recording span in nanoseconds; the scrubber's axis. Undefined when the
     * file has no coverage to tell it, and the axis is the message position.
     */
    start?: bigint | undefined;
    end?: bigint | undefined;
    /** Where the topic has data and where it is missing, seconds from start. */
    covered: TimeSpan[];
    gaps: TimeSpan[];
    /**
     * Which messages each chunk holds. Without it, parts of the topic cannot
     * be read on their own and it is read front to back.
     */
    index?: TopicIndex | undefined;
}

/** A decoded message as previews hold it. */
export interface TimedMessage {
    logTime: bigint;
    /** Position in the topic, counted from 0, when known. */
    index?: number | undefined;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    data?: any;
}

/** Whether any part of the topic can be loaded without what comes before. */
export const isRandomAccess = (timeline: TopicTimeline): boolean =>
    timeline.index !== undefined;

/** Whether positions of loaded messages are exact (see `TopicIndex`). */
export const hasExactPositions = (timeline: TopicTimeline): boolean =>
    timeline.index === undefined || timeline.index.exact;

/**
 * The chunk holding position `position`, or the first one after it, by
 * binary search over the chunks' first positions.
 */
function chunkOfPosition(index: TopicIndex, position: number): number {
    let low = 0;
    let high = index.first.length - 1;
    while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        if ((index.first[mid] ?? 0) <= position) low = mid;
        else high = mid - 1;
    }
    return low;
}

/** Log time of the message at `position`, interpolated within its chunk. */
export function timeOfPosition(
    timeline: TopicTimeline,
    position: number,
): bigint | undefined {
    const index = timeline.index;
    if (!index || index.first.length === 0) return undefined;
    const chunk = chunkOfPosition(index, position);
    const first = index.first[chunk] ?? 0;
    const next = index.next[chunk] ?? first;
    const start = index.start[chunk] ?? 0n;
    const end = index.end[chunk] ?? start;
    if (next - first <= 1) return start;
    const fraction = Math.min(
        1,
        Math.max(0, (position - first) / (next - first - 1)),
    );
    return start + BigInt(Math.round(Number(end - start) * fraction));
}

/**
 * Position of the message logged closest to `time`, interpolated within the
 * chunk that holds it; between chunks, the next chunk's first message.
 */
export function positionAtTime(timeline: TopicTimeline, time: bigint): number {
    const index = timeline.index;
    if (!index || index.first.length === 0) return 0;
    let low = 0;
    let high = index.end.length - 1;
    // First chunk that ends at or after `time`
    while (low < high) {
        const mid = Math.floor((low + high) / 2);
        if ((index.end[mid] ?? 0n) < time) low = mid + 1;
        else high = mid;
    }
    const first = index.first[low] ?? 0;
    const next = index.next[low] ?? first;
    const start = index.start[low] ?? 0n;
    const end = index.end[low] ?? start;
    if (time <= start || end <= start) return first;
    const fraction = Number(time - start) / Number(end - start);
    return Math.min(
        next - 1,
        first + Math.round(fraction * Math.max(0, next - first - 1)),
    );
}

/** The scrubber's axis: where on the track (0 to 1) a message lies. */
export function fractionOf(
    timeline: TopicTimeline,
    message: { logTime: bigint; index?: number | undefined },
    fallbackPosition: number,
): number {
    const { start, end } = timeline;
    if (start !== undefined && end !== undefined && end > start) {
        return clamp01(Number(message.logTime - start) / Number(end - start));
    }
    const position = message.index ?? fallbackPosition;
    return timeline.total > 1 ? clamp01(position / (timeline.total - 1)) : 0;
}

/** Inverse of `fractionOf` for a point on the track: a position. */
export function positionAtFraction(
    timeline: TopicTimeline,
    fraction: number,
): number {
    const { start, end } = timeline;
    if (
        start !== undefined &&
        end !== undefined &&
        end > start &&
        timeline.index
    ) {
        return positionAtTime(
            timeline,
            start + BigInt(Math.round(Number(end - start) * clamp01(fraction))),
        );
    }
    return Math.round(clamp01(fraction) * Math.max(0, timeline.total - 1));
}

/** Where on the track a position lies, before its message is loaded. */
export function fractionOfPosition(
    timeline: TopicTimeline,
    position: number,
): number {
    const time = timeOfPosition(timeline, position);
    if (time !== undefined)
        return fractionOf(timeline, { logTime: time }, position);
    return timeline.total > 1 ? clamp01(position / (timeline.total - 1)) : 0;
}

const clamp01 = (value: number): number =>
    Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;

const pad = (value: number, length = 2): string =>
    String(value).padStart(length, '0');

/** Local time of day with milliseconds, as previews label messages. */
export function clockWithMillis(logTime: bigint): string {
    const date = new Date(Number(logTime / 1_000_000n));
    return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
}
