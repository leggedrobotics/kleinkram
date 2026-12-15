import {
    computeTopicStats,
    CoverageSpanMs,
    mergeSpans,
    recordingBoundsFromMs,
    RecordingChannel,
    RecordingChunk,
} from '@kleinkram/shared';
import { ExtractedTopicInfo } from './file-handler.interface';
import { RecordingTimes } from './time';
import { TopicStatsByName } from './topic-stats';

/**
 * What ingestion stores about a file without an index (a log, a receiver
 * stream): its topics, their statistics and the time span they cover.
 */
export interface TimelineTopics {
    topics: ExtractedTopicInfo[];
    stats: TopicStatsByName;
    recordingTimes: RecordingTimes;
}

/** Width of the time bins that stand in for MCAP chunks. */
const BIN_MS = 1000;
/** Bins are merged above this many, so the coverage stays small. */
const MAX_CHUNKS = 1000;

interface TopicCounter {
    type: string;
    count: number;
    /** Messages with a usable time; the rate only counts those. */
    timed: number;
}

/**
 * Collects message times in bins of {@link BIN_MS}, the chunks of a log:
 * {@link computeTopicStats} then derives coverage and rate exactly as it does
 * for an MCAP. A log has no index, so the bins are made up while scanning.
 */
export class TopicTimeline {
    private readonly topics = new Map<string, TopicCounter>();
    private readonly bins = new Map<
        number,
        { start: number; end: number; topics: Set<string> }
    >();
    private start: number | undefined;
    private end: number | undefined;

    add(topic: string, type: string, time: number | undefined): void {
        let counter = this.topics.get(topic);
        if (!counter) {
            counter = { type, count: 0, timed: 0 };
            this.topics.set(topic, counter);
        }
        counter.count++;
        if (time === undefined) return;
        counter.timed++;
        this.start = Math.min(this.start ?? time, time);
        this.end = Math.max(this.end ?? time, time);

        const key = Math.floor(time / BIN_MS);
        const bin = this.bins.get(key);
        if (bin) {
            bin.start = Math.min(bin.start, time);
            bin.end = Math.max(bin.end, time);
            bin.topics.add(topic);
        } else {
            this.bins.set(key, {
                start: time,
                end: time,
                topics: new Set([topic]),
            });
        }
    }

    /** Adds `type` to a topic seen in several framings. */
    addType(topic: string, type: string): void {
        const counter = this.topics.get(topic);
        if (!counter) return;
        const types = counter.type.split(', ');
        if (!types.includes(type)) counter.type = [...types, type].join(', ');
    }

    /**
     * With `events`, the topics are events rather than streams (the levels
     * of a text log), see {@link stats}.
     */
    finish({ events = false }: { events?: boolean } = {}): TimelineTopics {
        const names = [...this.topics.keys()];
        const idOf = new Map(names.map((name, index) => [name, index]));
        const channels: RecordingChannel[] = names.map((name, index) => ({
            id: index,
            topic: name,
            // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
            messageCount: this.topics.get(name)!.timed,
        }));

        return {
            topics: names.map((name) => {
                // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
                const counter = this.topics.get(name)!;
                return {
                    name,
                    type: counter.type,
                    nrMessages: BigInt(counter.count),
                    frequency: 0,
                };
            }),
            stats: this.stats(events, idOf, channels),
            recordingTimes: recordingBoundsFromMs(this.start, this.end),
        };
    }

    /**
     * Per topic, as for an MCAP. Events are not streams, though: nine errors
     * in twenty minutes would read as an error stream covering the whole
     * log. Their coverage marks where they are instead, at the resolution of
     * one chunk.
     */
    private stats(
        events: boolean,
        idOf: Map<string, number>,
        channels: RecordingChannel[],
    ): TopicStatsByName {
        const chunks = this.chunks(idOf);
        const stats = computeTopicStats(chunks, channels);
        if (!events || this.start === undefined) return stats;

        const origin = this.start;
        for (const [topic, topicStats] of stats) {
            const id = idOf.get(topic);
            const spans = chunks
                .filter(
                    (chunk) =>
                        id !== undefined && chunk.channelIds.includes(id),
                )
                .map((chunk) => ({
                    start: Number(chunk.startTime / 1_000_000n) - origin,
                    end: Number(chunk.endTime / 1_000_000n) - origin,
                }))
                // A fresh array from `map`, so sorting in place reaches no caller.
                // eslint-disable-next-line unicorn/no-array-sort
                .sort((a, b) => a.start - b.start);
            topicStats.coverage = mergeSpans(spans, this.chunkMs).map(
                (span): CoverageSpanMs => [span.start, span.end],
            );
        }
        return stats;
    }

    /** Time one chunk stands for, set by {@link chunks}. */
    private chunkMs = BIN_MS;

    private chunks(idOf: Map<string, number>): RecordingChunk[] {
        if (this.bins.size === 0) return [];
        // A loop, not `Math.min(...keys)`: a day-long log has more bins than
        // a call can take arguments.
        let first = Infinity;
        let last = -Infinity;
        for (const key of this.bins.keys()) {
            first = Math.min(first, key);
            last = Math.max(last, key);
        }
        // Bins merged into one chunk, so a long log has at most MAX_CHUNKS.
        const factor = Math.max(1, Math.ceil((last - first + 1) / MAX_CHUNKS));
        this.chunkMs = factor * BIN_MS;

        const merged = new Map<
            number,
            { start: number; end: number; topics: Set<string> }
        >();
        for (const [key, bin] of this.bins) {
            const group = Math.floor((key - first) / factor);
            const chunk = merged.get(group);
            if (chunk) {
                chunk.start = Math.min(chunk.start, bin.start);
                chunk.end = Math.max(chunk.end, bin.end);
                for (const topic of bin.topics) chunk.topics.add(topic);
            } else {
                merged.set(group, { ...bin, topics: new Set(bin.topics) });
            }
        }

        return [...merged.values()].map((chunk) => ({
            startTime: BigInt(chunk.start) * 1_000_000n,
            endTime: BigInt(chunk.end) * 1_000_000n,
            compression: '',
            compressedSize: 0n,
            uncompressedSize: 0n,
            channelIds: [...chunk.topics].map(
                // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
                (topic) => idOf.get(topic)!,
            ),
            hasMessageIndex: true,
        }));
    }
}

export const concat = (a: Uint8Array, b: Uint8Array): Uint8Array => {
    if (a.length === 0) return b;
    const joined = new Uint8Array(a.length + b.length);
    joined.set(a);
    joined.set(b, a.length);
    return joined;
};

/** The pieces as one array. */
const joinAll = (pieces: Uint8Array[]): Uint8Array => {
    let total = 0;
    for (const piece of pieces) total += piece.length;
    const joined = new Uint8Array(total);
    let at = 0;
    for (const piece of pieces) {
        joined.set(piece, at);
        at += piece.length;
    }
    return joined;
};

/** Re-cuts a byte stream into windows of at least `size` bytes. */
export async function* windows(
    source: AsyncIterable<Uint8Array>,
    size: number,
): AsyncGenerator<Uint8Array> {
    let pending: Uint8Array[] = [];
    let length = 0;
    for await (const piece of source) {
        pending.push(piece);
        length += piece.length;
        if (length >= size) {
            yield joinAll(pending);
            pending = [];
            length = 0;
        }
    }
    if (length > 0) yield joinAll(pending);
}

/** Holds back the first bytes of a stream to look at, then replays them. */
export async function peek(
    source: AsyncIterable<Uint8Array>,
    length: number,
): Promise<{
    sample: Uint8Array;
    isComplete: boolean;
    stream: AsyncIterable<Uint8Array>;
    /** Stops reading the source, for a caller that does not read `stream`. */
    close: () => Promise<void>;
}> {
    const iterator = source[Symbol.asyncIterator]();
    const head: Uint8Array[] = [];
    let sample: Uint8Array = new Uint8Array(0);
    let done = false;
    while (sample.length < length) {
        const next = await iterator.next();
        if (next.done) {
            done = true;
            break;
        }
        head.push(next.value);
        sample = concat(sample, next.value);
    }
    const close = async (): Promise<void> => {
        if (done) return;
        done = true;
        await iterator.return?.();
    };
    async function* replay(): AsyncGenerator<Uint8Array> {
        try {
            yield* head;
            while (!done) {
                const next = await iterator.next();
                if (next.done) {
                    done = true;
                    return;
                }
                yield next.value;
            }
        } finally {
            // the reader stopped early or failed: release the file or download
            await close();
        }
    }
    return {
        sample: sample.subarray(0, length),
        isComplete: done && sample.length <= length,
        stream: replay(),
        close,
    };
}
