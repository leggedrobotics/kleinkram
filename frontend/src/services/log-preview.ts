import type { TopicDto } from '@kleinkram/api-dto/types/topic.dto';
import {
    ANSI_ESCAPE,
    decodeNovatelPosition,
    decodeNovatelVersion,
    decodeTextSample,
    decodeUtf8Sample,
    detectLogFormat,
    gpsToUnixMs,
    hasValidGpsTime,
    LOG_SAMPLE_BYTES,
    LogEntryReader,
    LogFormat,
    logLevelTopic,
    NOVATEL_FRAMING_LABELS,
    NovatelFrame,
    NovatelFraming,
    NovatelPosition,
    NovatelReceiver,
    parseLogTimestamp,
    scanNovatelFrames,
} from '@kleinkram/shared';

/**
 * Reads `length` bytes from `start` with a Range request. Stops reading at the
 * length even if the storage backend ignores the header and sends everything.
 * Returns undefined when the request fails, or when a range past the start of
 * the file is answered with the whole object (reading up to the offset would
 * pull the file we are trying not to download).
 */
export async function fetchByteRange(
    url: string,
    start: number,
    length: number,
): Promise<Uint8Array | undefined> {
    if (length <= 0) return new Uint8Array(0);
    const response = await fetch(url, {
        headers: {
            Range: `bytes=${String(start)}-${String(start + length - 1)}`,
        },
    });
    if (!response.ok) return undefined;
    if (start > 0 && response.status !== 206) {
        await response.body?.cancel();
        return undefined;
    }

    const bytes = new Uint8Array(length);
    let received = 0;
    const reader = response.body?.getReader();
    if (reader) {
        while (received < length) {
            const { done, value } = await reader.read();
            if (done) break;
            const take = Math.min(value.length, length - received);
            bytes.set(value.subarray(0, take), received);
            received += take;
        }
        await reader.cancel();
    } else {
        const whole = new Uint8Array(await response.arrayBuffer());
        const take = Math.min(whole.length, length);
        bytes.set(whole.subarray(0, take));
        received = take;
    }
    return bytes.subarray(0, received);
}

/** Reads the first bytes of a `.log` file and tells which viewer it needs. */
export async function detectRemoteLogFormat(
    url: string,
    size: number,
): Promise<LogFormat | undefined> {
    const sample = await fetchByteRange(url, 0, LOG_SAMPLE_BYTES);
    if (!sample) return undefined;
    return detectLogFormat(sample, size <= sample.length);
}

// --- Text logs ---

/** Bytes of a text log shown at once, the same cap as the other text previews. */
export const TEXT_LOG_WINDOW_BYTES = 2 * 1024 * 1024;

export interface TextLogWindow {
    text: string;
    /** Byte range shown. */
    start: number;
    end: number;
}

/**
 * The first or the last `TEXT_LOG_WINDOW_BYTES` of a text log. A window that
 * starts or ends inside the file drops the partial line at its cut.
 */
export async function fetchTextLogWindow(
    url: string,
    size: number,
    part: 'start' | 'end',
): Promise<TextLogWindow | undefined> {
    const length = Math.min(size, TEXT_LOG_WINDOW_BYTES);
    const start = part === 'end' ? size - length : 0;
    const bytes = await fetchByteRange(url, start, length);
    if (!bytes) return undefined;

    const end = start + bytes.length;
    const cutAtEnd = end < size;
    const cutAtStart = start > 0;

    let body = bytes;
    let droppedAtStart = 0;
    if (cutAtStart) {
        const newline = body.indexOf(0x0a);
        if (newline !== -1) {
            droppedAtStart = newline + 1;
            body = body.subarray(droppedAtStart);
        }
    }
    if (cutAtEnd) {
        const newline = body.lastIndexOf(0x0a);
        if (newline !== -1) body = body.subarray(0, newline + 1);
    }
    return {
        text: decodeTextSample(body, cutAtEnd),
        start: start + droppedAtStart,
        end,
    };
}

// --- NovAtel receiver logs ---

/** Read in full: message statistics and receiver details come from here. */
const NOVATEL_HEAD_BYTES = 4 * 1024 * 1024;
/** Windows sampled across the rest of a large log for the track. */
const NOVATEL_SAMPLE_WINDOWS = 24;
const NOVATEL_SAMPLE_BYTES = 128 * 1024;
const NOVATEL_SAMPLE_CONCURRENCY = 4;
/** Track points kept for the map; more adds nothing a preview can show. */
export const MAX_TRACK_POINTS = 4000;

/** Preferred position source first: INS output beats the GNSS-only fix. */
const POSITION_SOURCES = [
    'INSPVAX',
    'INSPVA',
    'INSPVAS',
    'BESTPOS',
    'BESTGNSSPOS',
    'PSRPOS',
    'PPPPOS',
];

export interface NovatelMessageStats {
    name: string;
    id?: number | undefined;
    framing: NovatelFraming;
    count: number;
    /** Messages per second over the span they were seen in, if measurable. */
    rate?: number | undefined;
}

export interface NovatelTrackPoint extends NovatelPosition {
    /** Positions were skipped before this one (between sampled windows). */
    gapBefore?: boolean;
}

export interface NovatelSummary {
    receiver?: NovatelReceiver | undefined;
    /** Unix ms of the first and last valid GPS time seen. */
    startTime?: number | undefined;
    endTime?: number | undefined;
    messages: NovatelMessageStats[];
    messageCount: number;
    /** Bytes the statistics were taken from (the whole file if not truncated). */
    scannedBytes: number;
    truncated: boolean;
    /** Message the track was taken from, e.g. INSPVAX. */
    trackSource?: string | undefined;
    track: NovatelTrackPoint[];
    /** Last decoded position, for the solution status. */
    latest?: NovatelTrackPoint | undefined;
}

interface WindowResult {
    positions: (NovatelPosition & { source: string })[];
    firstTime?: number;
    lastTime?: number;
    /** Continues the bytes before it, so no positions were skipped between. */
    contiguous?: boolean;
}

const frameTime = (
    frame: Parameters<typeof hasValidGpsTime>[0],
): number | undefined =>
    hasValidGpsTime(frame)
        ? // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
          gpsToUnixMs(frame.week!, frame.milliseconds!)
        : undefined;

const scanWindow = (bytes: Uint8Array, contiguous: boolean): WindowResult => {
    const { frames } = scanNovatelFrames(bytes);
    const result: WindowResult = { positions: [], contiguous };
    for (const frame of frames) {
        const time = frameTime(frame);
        if (time !== undefined) {
            result.firstTime ??= time;
            result.lastTime = time;
        }
        const position = decodeNovatelPosition(bytes, frame);
        if (position) result.positions.push(position);
    }
    return result;
};

const keyOf = (framing: NovatelFraming, name: string): string =>
    `${framing}:${name}`;

/** Runs `tasks` with at most `limit` in flight, keeping their order. */
async function inBatches<T>(
    tasks: (() => Promise<T>)[],
    limit: number,
): Promise<T[]> {
    const results: T[] = Array.from({ length: tasks.length });
    let next = 0;
    const worker = async (): Promise<void> => {
        while (next < tasks.length) {
            const index = next++;
            // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
            results[index] = await tasks[index]!();
        }
    };
    await Promise.all(
        Array.from({ length: Math.min(limit, tasks.length) }, worker),
    );
    return results;
}

/** Every n-th point, keeping the mark of a gap that falls between two kept ones. */
export const thin = <T extends { gapBefore?: boolean | undefined }>(
    points: T[],
    max: number,
): T[] => {
    if (points.length <= max) return points;
    const stride = points.length / max;
    const kept: T[] = [];
    let previous = -1;
    for (let index = 0; index < max; index++) {
        const at = Math.floor(index * stride);
        const gap = points
            .slice(previous + 1, at + 1)
            .some((point) => point.gapBefore);
        // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
        kept.push({ ...points[at]!, gapBefore: index > 0 && gap });
        previous = at;
    }
    return kept;
};

export interface SampledWindow {
    bytes: Uint8Array;
    /** Continues the bytes before it, so nothing was skipped between. */
    contiguous: boolean;
}

/**
 * The bytes of a receiver log after its head. Up to
 * `NOVATEL_SAMPLE_WINDOWS + 1` windows' worth they are read whole; beyond
 * that, windows are spread over them without overlapping, the last one
 * ending at the end of the file. Each window starts mid-message and
 * resynchronizes.
 */
export async function fetchSampledWindows(
    url: string,
    from: number,
    size: number,
): Promise<SampledWindow[]> {
    const rest = size - from;
    if (rest <= 0) return [];
    if (rest <= (NOVATEL_SAMPLE_WINDOWS + 1) * NOVATEL_SAMPLE_BYTES) {
        const bytes = await fetchByteRange(url, from, rest);
        return bytes ? [{ bytes, contiguous: true }] : [];
    }
    // Consecutive offsets are (rest - W) / N > W apart, so windows never overlap
    // each other or the head.
    const offsets = Array.from(
        { length: NOVATEL_SAMPLE_WINDOWS },
        (_, index) =>
            from +
            Math.floor(
                ((index + 1) * (rest - NOVATEL_SAMPLE_BYTES)) /
                    NOVATEL_SAMPLE_WINDOWS,
            ),
    );
    const sampled = await inBatches(
        offsets.map(
            (offset) => async () =>
                fetchByteRange(url, offset, NOVATEL_SAMPLE_BYTES),
        ),
        NOVATEL_SAMPLE_CONCURRENCY,
    );
    return sampled
        .filter((bytes): bytes is Uint8Array => bytes !== undefined)
        .map((bytes) => ({ bytes, contiguous: false }));
}

/**
 * One source for the whole track: mixing INS and GNSS-only fixes would
 * zig-zag between two solutions of the same antenna. Each list after the
 * first is a separate window, so its first point follows a gap.
 */
const buildTrack = (
    windows: WindowResult[],
): { trackSource: string | undefined; track: NovatelTrackPoint[] } => {
    const trackSource = POSITION_SOURCES.find((source) =>
        windows.some((window) =>
            window.positions.some((position) => position.source === source),
        ),
    );
    const track: NovatelTrackPoint[] = [];
    for (const window of windows) {
        let first = !window.contiguous;
        for (const position of window.positions) {
            if (position.source !== trackSource) continue;
            track.push({ ...position, gapBefore: first && track.length > 0 });
            first = false;
        }
    }
    return { trackSource, track };
};

/**
 * Summarizes a NovAtel log without downloading it: the first 4 MB are read
 * whole for the message table and receiver details, and a large file is
 * sampled in small windows across its length (the last one at the very end)
 * for the track and the end time.
 */
export async function loadNovatelSummary(
    url: string,
    size: number,
): Promise<NovatelSummary | undefined> {
    const head = await fetchByteRange(url, 0, NOVATEL_HEAD_BYTES);
    if (!head) return undefined;
    const truncated = head.length < size;

    const { frames, endOffset } = scanNovatelFrames(head);
    const stats = new Map<
        string,
        NovatelMessageStats & {
            first?: number | undefined;
            last?: number | undefined;
        }
    >();
    let receiver: NovatelReceiver | undefined;
    let startTime: number | undefined;
    let endTime: number | undefined;
    const headPositions: (NovatelPosition & { source: string })[] = [];

    for (const frame of frames) {
        const key = keyOf(frame.framing, frame.name);
        let entry = stats.get(key);
        if (!entry) {
            entry = {
                name: frame.name,
                id: frame.id,
                framing: frame.framing,
                count: 0,
            };
            stats.set(key, entry);
        }
        entry.count++;

        const time = frameTime(frame);
        if (time !== undefined) {
            entry.first ??= time;
            entry.last = time;
            startTime = Math.min(startTime ?? time, time);
            endTime = Math.max(endTime ?? time, time);
        }
        receiver ??= decodeNovatelVersion(head, frame);
        const position = decodeNovatelPosition(head, frame);
        if (position) headPositions.push(position);
    }

    // From the end of the last complete frame, so a frame cut by the head is
    // read whole when the rest is read contiguously.
    const sampled = truncated
        ? await fetchSampledWindows(
              url,
              endOffset > 0 ? endOffset : head.length,
              size,
          )
        : [];
    const windows = sampled.map((window) =>
        scanWindow(window.bytes, window.contiguous),
    );
    for (const window of windows) {
        // GPS time may only be acquired after the head.
        if (window.firstTime !== undefined)
            startTime = Math.min(
                startTime ?? window.firstTime,
                window.firstTime,
            );
        if (window.lastTime !== undefined)
            endTime = Math.max(endTime ?? window.lastTime, window.lastTime);
    }

    const messages = [...stats.values()]
        .map(({ first, last, ...entry }) => {
            const span =
                first !== undefined && last !== undefined
                    ? (last - first) / 1000
                    : 0;
            return {
                ...entry,
                rate:
                    entry.count > 1 && span > 0
                        ? (entry.count - 1) / span
                        : undefined,
            };
        })
        .toSorted((a, b) => b.count - a.count);

    const { trackSource, track } = buildTrack([
        { positions: headPositions, contiguous: true },
        ...windows,
    ]);

    return {
        receiver,
        startTime,
        endTime,
        messages,
        messageCount: frames.length,
        scannedBytes: head.length,
        truncated,
        trackSource,
        track: thin(track, MAX_TRACK_POINTS),
        latest: track.at(-1),
    };
}

/**
 * The message types the browser counted in the head of a NovAtel log, as
 * topic rows: the stand-in for a log uploaded before logs were indexed. One
 * row per name, as ingestion stores them.
 */
export const summaryTopics = (
    summary: NovatelSummary | undefined,
): TopicDto[] => {
    const rows = new Map<string, TopicDto>();
    for (const message of summary?.messages ?? []) {
        const label = NOVATEL_FRAMING_LABELS[message.framing];
        const row = rows.get(message.name);
        if (row) {
            row.nrMessages = (row.nrMessages ?? 0n) + BigInt(message.count);
            if (!row.type.split(', ').includes(label))
                row.type = `${row.type}, ${label}`;
            row.frequency ??= message.rate ?? null;
            continue;
        }
        rows.set(message.name, {
            name: message.name,
            type: label,
            nrMessages: BigInt(message.count),
            frequency: message.rate ?? null,
            firstSeen: null,
            lastSeen: null,
            chunkCount: null,
            coverage: null,
        });
    }
    return [...rows.values()];
};

// --- Entries of one topic ---

/** Bytes read per request while looking for the entries of one topic. */
const ENTRY_WINDOW_BYTES = 2 * 1024 * 1024;
/** Bytes one "Load more" reads at most before it hands back what it found. */
const ENTRY_SCAN_BUDGET_BYTES = 32 * 1024 * 1024;
/** Kept after the last NovAtel frame of a window, see the ingestion scan. */
const MAX_CARRY_BYTES = 128 * 1024;
/** Body bytes shown for a binary message nothing decodes. */
const HEX_PREVIEW_BYTES = 48;

/** One message of a NovAtel log or one entry of a text log. */
export interface LogEntry {
    /** Unix ms, when the message or entry carries a usable time. */
    time?: number | undefined;
    /** The text as written: an ASCII message, or the lines of an entry. */
    text?: string | undefined;
    /** Decoded fields, for the binary messages the preview understands. */
    fields?: [string, string][] | undefined;
    /** Start of the body of a binary message nothing decodes. */
    hex?: string | undefined;
    /** NovAtel framing label, or the level of a text entry. */
    kind?: string | undefined;
}

export interface LogEntryPage {
    entries: LogEntry[];
    /** Bytes read so far, from the start of the file. */
    scanned: number;
    /** The whole file has been read. */
    done: boolean;
}

const asciiDecoder = new TextDecoder('latin1');

const formatNumber = (value: number, digits: number): string =>
    Number.isFinite(value) ? value.toFixed(digits) : '–';

const positionFields = (position: NovatelPosition): [string, string][] => {
    const fields: [string, string][] = [
        ['position type', position.positionType],
    ];
    if (position.insStatus) fields.push(['INS status', position.insStatus]);
    fields.push(
        [
            'lat / lon',
            `${formatNumber(position.lat, 7)}, ${formatNumber(position.lon, 7)}`,
        ],
        ['height', `${formatNumber(position.height, 2)} m`],
    );
    if (position.horizontalSigma !== undefined)
        fields.push([
            'σ horizontal',
            `${formatNumber(position.horizontalSigma, 3)} m`,
        ]);
    if (position.satellites !== undefined)
        fields.push(['satellites', String(position.satellites)]);
    return fields;
};

const hexOf = (bytes: Uint8Array): string =>
    [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join(' ');

/** The text of an ASCII frame, from its sync character to its checksum. */
const asciiFrameText = (bytes: Uint8Array, frame: NovatelFrame): string => {
    let start = frame.bodyOffset;
    // back to the `#` or `<` that opened the header
    while (start > 0 && bytes[start] !== 0x23 && bytes[start] !== 0x3c) start--;
    let end = frame.bodyOffset + frame.bodyLength;
    while (end < bytes.length && bytes[end] !== 0x0a && bytes[end] !== 0x0d)
        end++;
    return asciiDecoder.decode(bytes.subarray(start, end));
};

const novatelEntry = (bytes: Uint8Array, frame: NovatelFrame): LogEntry => {
    const time = hasValidGpsTime(frame)
        ? // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
          gpsToUnixMs(frame.week!, frame.milliseconds!)
        : undefined;
    const kind = NOVATEL_FRAMING_LABELS[frame.framing];
    const position = decodeNovatelPosition(bytes, frame);
    const receiver = position ? undefined : decodeNovatelVersion(bytes, frame);
    const fields = position
        ? positionFields(position)
        : receiver
          ? ([
                ['hardware', receiver.hardware],
                ['firmware', receiver.firmware],
                ['model', receiver.model],
                ['serial', receiver.serial],
            ] as [string, string][])
          : undefined;
    if (frame.framing === 'ascii' || frame.framing === 'abbreviated')
        return { time, kind, fields, text: asciiFrameText(bytes, frame) };
    return {
        time,
        kind,
        fields,
        hex: fields
            ? undefined
            : hexOf(
                  bytes.subarray(
                      frame.bodyOffset,
                      frame.bodyOffset +
                          Math.min(frame.bodyLength, HEX_PREVIEW_BYTES),
                  ),
              ),
    };
};

/**
 * Reads the messages of one NovAtel log type, or the entries of one level of
 * a text log, front to back. A log has no index, so each "Load more" goes on
 * reading where the last one stopped; the cursor keeps the place.
 */
export class LogTopicCursor {
    private offset = 0;
    private carry: Uint8Array = new Uint8Array(0);
    private anchored = false;
    private readonly entries = new LogEntryReader();
    private encoding: 'utf8' | 'windows-1252' | undefined;
    private decoder: TextDecoder | undefined;
    private restText = '';
    /** The text entry being read, until the next one starts. */
    private open: LogEntry | undefined;
    private openMatches = false;
    private ready: LogEntry[] = [];

    constructor(
        private readonly url: string,
        private readonly size: number,
        private readonly format: 'novatel' | 'text',
        private readonly topic: string,
    ) {}

    get done(): boolean {
        return this.offset >= this.size && this.ready.length === 0;
    }

    /** Up to `limit` more entries, or fewer once the scan budget is spent. */
    async next(limit: number): Promise<LogEntryPage> {
        let budget = ENTRY_SCAN_BUDGET_BYTES;
        while (this.ready.length < limit && this.offset < this.size) {
            if (budget <= 0) break;
            const length = Math.min(
                ENTRY_WINDOW_BYTES,
                this.size - this.offset,
            );
            const bytes = await fetchByteRange(this.url, this.offset, length);
            if (!bytes || bytes.length === 0)
                throw new Error('The log could not be read.');
            this.offset += bytes.length;
            budget -= bytes.length;
            const last = this.offset >= this.size;
            if (this.format === 'novatel') this.readNovatel(bytes, last);
            else this.readText(bytes, last);
        }
        const entries = this.ready.slice(0, limit);
        this.ready = this.ready.slice(limit);
        return {
            entries,
            scanned: this.offset,
            done: this.done,
        };
    }

    private readNovatel(window: Uint8Array, last: boolean): void {
        const bytes = new Uint8Array(this.carry.length + window.length);
        bytes.set(this.carry);
        bytes.set(window, this.carry.length);
        const { frames, endOffset, anchoredAtEnd } = scanNovatelFrames(bytes, {
            anchored: this.anchored,
        });
        for (const frame of frames)
            if (frame.name === this.topic)
                this.ready.push(novatelEntry(bytes, frame));
        // A frame cut by the window end is read again with the next one; an
        // abbreviated line there is still trusted if the carry follows a frame.
        const from = last
            ? bytes.length
            : Math.max(endOffset, bytes.length - MAX_CARRY_BYTES);
        this.carry = bytes.slice(from);
        this.anchored = from === endOffset && anchoredAtEnd;
    }

    private readText(window: Uint8Array, last: boolean): void {
        if (!this.encoding) {
            const sample = window.subarray(0, LOG_SAMPLE_BYTES);
            this.encoding =
                decodeUtf8Sample(sample, !last) === undefined
                    ? 'windows-1252'
                    : 'utf8';
            this.decoder = new TextDecoder(this.encoding);
        }
        // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
        const decoder = this.decoder!;
        const lines = (
            this.restText + decoder.decode(window, { stream: !last })
        ).split('\n');
        this.restText = last ? '' : (lines.pop() ?? '');
        for (const raw of lines) {
            const line = raw.replace(/\r$/, '').replaceAll(ANSI_ESCAPE, '');
            const { level, startsEntry } = this.entries.next(line);
            if (startsEntry) {
                this.closeEntry();
                this.openMatches = logLevelTopic(level) === this.topic;
                if (this.openMatches)
                    this.open = {
                        time: parseLogTimestamp(line),
                        kind: level,
                        text: line,
                    };
            } else if (this.openMatches && this.open) {
                this.open.text = `${this.open.text ?? ''}\n${line}`;
            }
        }
        if (last) this.closeEntry();
    }

    private closeEntry(): void {
        if (this.open) {
            // A blank line inside a traceback belongs to it, a trailing one
            // only separates the entry from the next.
            this.open.text = this.open.text?.trimEnd();
            this.ready.push(this.open);
        }
        this.open = undefined;
    }
}
