import {
    ANSI_ESCAPE,
    decodeUtf8Sample,
    detectLogFormat,
    gpsToUnixMs,
    hasValidGpsTime,
    LOG_SAMPLE_BYTES,
    LogEntryReader,
    LogFormat,
    logLevelTopic,
    NOVATEL_FRAMING_LABELS,
    NovatelFraming,
    parseLogTimestamp,
    scanNovatelFrames,
} from '@kleinkram/shared';
import {
    concat,
    peek,
    TimelineTopics,
    TopicTimeline,
    windows,
} from './topic-timeline';

/**
 * What ingestion stores about a `.log` file: one topic per NovAtel message
 * type or per text log level, their statistics, and the time span the
 * timestamps cover.
 */
export interface LogTopics extends TimelineTopics {
    format: LogFormat;
}

/** Topic type of the rows of a text log. */
export const TEXT_LOG_TOPIC_TYPE = 'log level';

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
    return { format: 'novatel', ...timeline.finish() };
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
    return { format: 'text', ...timeline.finish({ events: true }) };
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
