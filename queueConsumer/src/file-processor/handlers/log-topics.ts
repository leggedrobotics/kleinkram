import {
    ANSI_ESCAPE,
    computeTopicStats,
    CoverageSpanMs,
    decodeUtf8Sample,
    detectLogFormat,
    gpsToUnixMs,
    hasValidGpsTime,
    LOG_SAMPLE_BYTES,
    LogEntryReader,
    LogFormat,
    logLevelTopic,
    mergeSpans,
    NOVATEL_FRAMING_LABELS,
    NovatelFraming,
    parseLogTimestamp,
    RecordingChannel,
    RecordingChunk,
    scanNovatelFrames,
} from '@kleinkram/shared';
import { ExtractedTopicInfo } from './file-handler.interface';
import { RecordingTimes } from './time';
import { TopicStatsByName } from './topic-stats';

/**
 * What ingestion stores about a `.log` file: one topic per NovAtel message
 * type or per text log level, their statistics, and the time span the
 * timestamps cover.
 */
export interface LogTopics {
    format: LogFormat;
    topics: ExtractedTopicInfo[];
    stats: TopicStatsByName;
    recordingTimes: RecordingTimes;
}

/** Topic type of the rows of a text log. */
export const TEXT_LOG_TOPIC_TYPE = 'log level';

/** Width of the time bins that stand in for MCAP chunks. */
const BIN_MS = 1000;
/** Bins are merged above this many, so the coverage stays small. */
const MAX_CHUNKS = 1000;
/** Bytes scanned at once. */
const WINDOW_BYTES = 8 * 1024 * 1024;
/**
 * Bytes kept after the last frame of a window. A NovAtel frame is at most
 * 64 KiB of body plus its header, so anything further back is no frame.
 */
const MAX_CARRY_BYTES = 128 * 1024;
/**
 * Characters kept of one text line. The level and the time stamp are within
 * its first few dozen, so a line without end is not held in memory in full.
 */
const MAX_LINE_CHARS = 4096;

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
class TopicTimeline {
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

    finish(format: LogFormat): LogTopics {
        const names = [...this.topics.keys()];
        const idOf = new Map(names.map((name, index) => [name, index]));
        const channels: RecordingChannel[] = names.map((name, index) => ({
            id: index,
            topic: name,
            // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
            messageCount: this.topics.get(name)!.timed,
        }));

        return {
            format,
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
            stats: this.stats(format, idOf, channels),
            recordingTimes: {
                ...(this.start === undefined
                    ? {}
                    : { startDate: new Date(this.start) }),
                ...(this.end === undefined
                    ? {}
                    : { endDate: new Date(this.end) }),
            },
        };
    }

    /**
     * Per topic, as for an MCAP. A text log is not a set of streams but of
     * events, though: nine errors in twenty minutes would read as an error
     * stream covering the whole log. Its coverage marks where entries are
     * instead, at the resolution of one chunk.
     */
    private stats(
        format: LogFormat,
        idOf: Map<string, number>,
        channels: RecordingChannel[],
    ): TopicStatsByName {
        const chunks = this.chunks(idOf);
        const stats = computeTopicStats(chunks, channels);
        if (format !== 'text' || this.start === undefined) return stats;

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

const concat = (a: Uint8Array, b: Uint8Array): Uint8Array => {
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
async function* windows(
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

/** Every NovAtel message, one topic per message name. */
async function readNovatel(
    source: AsyncIterable<Uint8Array>,
    windowBytes: number,
): Promise<LogTopics> {
    const timeline = new TopicTimeline();
    const scan = (
        bytes: Uint8Array,
        anchored: boolean,
    ): { end: number; anchoredAtEnd: boolean } => {
        const { frames, endOffset, anchoredAtEnd } = scanNovatelFrames(bytes, {
            anchored,
        });
        for (const frame of frames) {
            const type =
                NOVATEL_FRAMING_LABELS[frame.framing as NovatelFraming];
            const time = hasValidGpsTime(frame)
                ? // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
                  gpsToUnixMs(frame.week!, frame.milliseconds!)
                : undefined;
            timeline.add(frame.name, type, time);
            timeline.addType(frame.name, type);
        }
        return { end: endOffset, anchoredAtEnd };
    };

    let carry: Uint8Array = new Uint8Array(0);
    // Whether the carry starts right after a frame, where an abbreviated line
    // cut by the window end is still trusted.
    let anchored = false;
    for await (const window of windows(source, windowBytes)) {
        const bytes = concat(carry, window);
        const { end, anchoredAtEnd } = scan(bytes, anchored);
        // A frame cut by the window end is read again with the next one.
        const from = Math.max(end, bytes.length - MAX_CARRY_BYTES);
        carry = bytes.slice(from);
        anchored = from === end && anchoredAtEnd;
    }
    if (carry.length > 0) scan(carry, anchored);
    return timeline.finish('novatel');
}

/** Every entry of a text log, one topic per level. */
async function readText(
    source: AsyncIterable<Uint8Array>,
    encoding: 'utf8' | 'windows-1252',
): Promise<LogTopics> {
    const timeline = new TopicTimeline();
    const entries = new LogEntryReader();
    const decoder = new TextDecoder(encoding);
    // The start of the line being read; the level and time stamp are at the
    // start, so a line without end (a blob, say) is not kept in full.
    let rest = '';
    const append = (text: string, from: number, to?: number): void => {
        if (rest.length < MAX_LINE_CHARS)
            rest += text.slice(
                from,
                Math.min(
                    to ?? text.length,
                    from + MAX_LINE_CHARS - rest.length,
                ),
            );
    };

    const readLine = (raw: string): void => {
        const line = raw.replaceAll(ANSI_ESCAPE, '');
        const { level, startsEntry } = entries.next(line);
        if (!startsEntry) return;
        timeline.add(
            logLevelTopic(level),
            TEXT_LOG_TOPIC_TYPE,
            parseLogTimestamp(line),
        );
    };

    for await (const piece of source) {
        const text = decoder.decode(piece, { stream: true });
        let from = 0;
        for (
            let newline = text.indexOf('\n');
            newline !== -1;
            newline = text.indexOf('\n', from)
        ) {
            append(text, from, newline);
            readLine(rest.replace(/\r$/, ''));
            rest = '';
            from = newline + 1;
        }
        append(text, from);
    }
    append(decoder.decode(), 0);
    if (rest !== '') readLine(rest.replace(/\r$/, ''));
    return timeline.finish('text');
}

/** Holds back the first bytes of a stream to look at, then replays them. */
async function peek(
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

/**
 * Reads a `.log` file once, front to back, and returns what ingestion stores
 * about it. The content decides how, as for the preview: a NovAtel receiver
 * log gets a topic per message type, a text log a topic per level, and any
 * other content none.
 */
export async function readLogTopics(
    source: AsyncIterable<Uint8Array>,
    { windowBytes = WINDOW_BYTES }: { windowBytes?: number } = {},
): Promise<LogTopics> {
    const { sample, isComplete, stream, close } = await peek(
        source,
        LOG_SAMPLE_BYTES,
    );
    const format = detectLogFormat(sample, isComplete);
    switch (format) {
        case 'novatel': {
            return readNovatel(stream, windowBytes);
        }
        case 'text': {
            // The same rule as the preview: UTF-8 if the start decodes as
            // such, otherwise the single-byte encoding of legacy tools.
            const isUtf8 = decodeUtf8Sample(sample, !isComplete) !== undefined;
            return readText(stream, isUtf8 ? 'utf8' : 'windows-1252');
        }
        default: {
            await close();
            return {
                format,
                topics: [],
                stats: new Map(),
                recordingTimes: {},
            };
        }
    }
}
