import {
    getCurrentScope,
    markRaw,
    onScopeDispose,
    reactive,
    Ref,
    ref,
    shallowRef,
} from 'vue';
import type {
    RecordingInsights,
    RecordingMetadata,
} from '../services/decoding-strategies/recording-insights';
import {
    type LogMessage,
    type SampleCostModel,
    sampleCostOf,
    type TopicIndex,
} from '../services/decoding-strategies/utilities';
import { PreviewClient } from '../services/preview-worker/client';
import type { WireReadOptions } from '../services/preview-worker/protocol';
import { formatPayload } from './rosmsg-utilities';

/** How much of a file that is read whole has been downloaded. */
export interface OpenProgressState {
    loaded: number;
    total: number;
}

export interface FetchOptions {
    limit?: number;
    /** Continue after the last loaded message (paging) */
    append?: boolean;
    /** Keep only every n-th message */
    stride?: number;
    /** Read chunks coarse-to-fine so the whole recording is covered early */
    progressive?: boolean;
    /**
     * Keep the messages already loaded and add the new ones in time order,
     * skipping messages that are already present. Used to refine a sampled
     * topic with a smaller stride.
     */
    merge?: boolean;
    /** Total number of messages of the topic, for uniform sampling */
    totalMessages?: number;
}

/**
 * A part of a topic a preview shows: positions when the topic index counts
 * them, otherwise a time range and how many of its messages to read.
 */
export interface RangeRequest {
    indexRange?: { start: number; end: number };
    window?: { start: bigint; end: bigint };
    limit?: number;
    /**
     * Keep at most `max` messages, the ones logged closest to `around`, so
     * that scrubbing through a topic of point clouds does not keep every
     * cloud it showed.
     */
    retain?: { around: bigint; max: number };
}

/** The part of a decoded message this module needs to order the previews. */
interface TimedMessage {
    logTime: bigint;
    index?: number | undefined;
}

/** Time order; messages with equal times by position where it is known. */
function compareMessages(a: TimedMessage, b: TimedMessage): number {
    if (a.logTime !== b.logTime) return a.logTime < b.logTime ? -1 : 1;
    return a.index !== undefined && b.index !== undefined
        ? a.index - b.index
        : 0;
}

/** Positions tell distinct messages with equal times apart. */
function sameMessage(a: TimedMessage, b: TimedMessage): boolean {
    return a.index !== undefined && b.index !== undefined
        ? a.index === b.index
        : a.logTime === b.logTime;
}

/** Messages of `loaded` closest in time to `around`, at most `max` of them. */
function retainAround(
    loaded: TimedMessage[],
    around: bigint,
    max: number,
): TimedMessage[] {
    if (loaded.length <= max) return loaded;
    const distance = (message: TimedMessage): bigint =>
        message.logTime > around
            ? message.logTime - around
            : around - message.logTime;
    const kept = new Set(
        loaded
            .toSorted((a, b) => {
                const da = distance(a);
                const db = distance(b);
                return da === db ? 0 : da < db ? -1 : 1;
            })
            .slice(0, max),
    );
    return loaded.filter((message) => kept.has(message));
}

/**
 * Numbers messages read front to back from the start of the topic, for
 * readers that do not report positions themselves.
 */
function numberInOrder(loaded: TimedMessage[]): TimedMessage[] {
    for (const [position, message] of loaded.entries()) {
        message.index ??= position;
    }
    return loaded;
}

/**
 * How long decoded messages are buffered before they reach the UI.
 * Appending one at a time makes every viewer re-render — and re-derive its
 * tracks, series and SVG paths over the whole array — once per message,
 * which is what froze the page while a topic loaded. At ten batches per
 * second the progress counter still moves visibly.
 */
const FLUSH_INTERVAL_MS = 100;

/**
 * Seconds of full-rate frames kept behind the playhead. Scrubbing back a
 * little stays smooth; anything older is dropped, so playing through a long
 * recording does not accumulate every frame in memory.
 */
const WINDOW_KEEP_BEHIND_NS = 2_000_000_000n;

/** Message objects as the previews hold them. */
interface PreviewMessage extends TimedMessage {
    /** Filled in around the playhead, not part of the sample. */
    dense?: boolean;
}

/**
 * Merges a batch of freshly decoded messages into the ones already loaded,
 * keeping the result ordered by log time. Returns a new array so that the
 * reactive store is written once per batch instead of once per message.
 */
function mergeBatch(
    loaded: TimedMessage[],
    batch: TimedMessage[],
    dedupeByTime: boolean,
): TimedMessage[] {
    if (batch.length === 0) return loaded;
    batch.sort(compareMessages);

    // Sequential loading delivers messages in time order, so the batch
    // usually belongs at the end; progressive (coarse-to-fine) loading
    // delivers them out of order and needs the full merge below.
    const last = loaded.at(-1);
    const first = batch[0];
    if (
        last === undefined ||
        (first !== undefined && last.logTime < first.logTime)
    ) {
        return [...loaded, ...batch];
    }

    const merged: TimedMessage[] = [];
    // When refining an already sampled topic, a message whose log time is
    // present already is one that was loaded before; distinct records with
    // equal timestamps are kept during ordinary loads.
    const appendFromBatch = (message: TimedMessage): void => {
        const previous = merged.at(-1);
        if (dedupeByTime && previous && sameMessage(previous, message)) return;
        merged.push(message);
    };

    let read = 0;
    let write = 0;
    while (read < loaded.length && write < batch.length) {
        const existing = loaded[read];
        const incoming = batch[write];
        if (
            existing !== undefined &&
            incoming !== undefined &&
            compareMessages(incoming, existing) < 0
        ) {
            appendFromBatch(incoming);
            write++;
        } else {
            if (existing !== undefined) merged.push(existing);
            read++;
        }
    }
    for (; read < loaded.length; read++) {
        const existing = loaded[read];
        if (existing !== undefined) merged.push(existing);
    }
    for (; write < batch.length; write++) {
        const incoming = batch[write];
        if (incoming !== undefined) appendFromBatch(incoming);
    }
    return merged;
}

interface MessageBatcher {
    add: (message: TimedMessage) => void;
    /** Hands over whatever is buffered right away */
    flush: () => void;
    /** Drops the buffer and any pending flush */
    cancel: () => void;
}

/**
 * Buffers decoded messages and hands them to `commit` at most every
 * FLUSH_INTERVAL_MS, so that decoding a topic does not re-render the
 * viewers once per message.
 */
function createMessageBatcher(
    commit: (batch: TimedMessage[]) => void,
    isCanceled: () => boolean,
): MessageBatcher {
    const pending: TimedMessage[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;

    const clear = (): void => {
        if (timer !== undefined) clearTimeout(timer);
        timer = undefined;
    };

    const flush = (): void => {
        clear();
        // A flush that was scheduled before the topic got canceled must
        // not write into the preview of the load that replaced it.
        if (isCanceled() || pending.length === 0) return;
        commit(pending.splice(0));
    };

    return {
        add: (message: TimedMessage): void => {
            pending.push(message);
            timer ??= setTimeout(flush, FLUSH_INTERVAL_MS);
        },
        flush,
        cancel: (): void => {
            clear();
            pending.length = 0;
        },
    };
}

/** The time range of the chunks holding the positions `range`. */
function windowOfPositions(
    index: TopicIndex,
    range: { start: number; end: number },
): { start: bigint; end: bigint } | undefined {
    let start: bigint | undefined;
    let end: bigint | undefined;
    for (let chunk = 0; chunk < index.first.length; chunk++) {
        if ((index.next[chunk] ?? 0) <= range.start) continue;
        if ((index.first[chunk] ?? 0) >= range.end) break;
        const chunkStart = index.start[chunk] ?? 0n;
        const chunkEnd = (index.end[chunk] ?? 0n) + 1n;
        if (start === undefined || chunkStart < start) start = chunkStart;
        if (end === undefined || chunkEnd > end) end = chunkEnd;
    }
    return start === undefined || end === undefined
        ? undefined
        : { start, end };
}

export function useRosmsgPreview(): {
    isReaderReady: Ref<boolean, boolean>;
    readerError: Ref<string | null, string | null>;
    /** Bytes downloaded while the file opens, for formats read whole. */
    openProgress: Ref<OpenProgressState | null>;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    topicPreviews: Record<string, any[]>;
    topicLoadingState: Record<string, boolean>;
    topicErrors: Record<string, string | null>;
    init: (
        url: string,
        type: 'mcap' | 'rosbag' | 'db3',
        missionUuid?: string,
    ) => Promise<void>;
    fetchTopicMessages: (
        topicName: string,
        options?: FetchOptions,
    ) => Promise<void>;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    formatPayload: (data: any) => string;
    cancelTopic: (topicName: string) => void;
    /** Bytes a sampled read of a topic downloads at this stride. */
    sampleCost: (topicName: string, stride: number) => number | undefined;
    /** Per topic, which messages each chunk of the open file holds. */
    topicIndexes: Ref<Record<string, TopicIndex>>;
    /**
     * Load a part of a topic, keeping what is loaded already. Topics without
     * an index, or files whose reader cannot read parts, are read front to
     * back up to the end of the request instead.
     */
    fetchTopicRange: (
        topicName: string,
        request: RangeRequest,
    ) => Promise<void>;
    /**
     * Load every message of a topic in [from, until), keeping only the full-
     * rate frames between `playhead` minus a short margin and `until`.
     */
    fetchTopicWindow: (
        topicName: string,
        from: bigint,
        until: bigint,
        playhead: bigint,
        onFailed?: () => void,
    ) => Promise<void>;
    reset: () => void;
    dbSchema?: Ref<string | null>;
    insights: Ref<RecordingInsights | null>;
    readAttachment: (index: number) => Promise<Uint8Array | undefined>;
    readMetadata: () => Promise<RecordingMetadata[]>;
} {
    const isReaderReady = ref(false);
    const readerError = ref<string | null>(null);
    const openProgress = ref<OpenProgressState | null>(null);
    const isReady = (): boolean => isReaderReady.value;
    /** The file being opened; topic loads asked for meanwhile wait on it. */
    let opening: Promise<void> | undefined;
    /**
     * Topic loads asked for before the file started opening, while the page
     * still fetches its download link. `init` starts them.
     */
    const queued = new Map<string, FetchOptions | undefined>();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const topicPreviews = reactive<Record<string, any[]>>({});
    const topicLoadingState = reactive<Record<string, boolean>>({});

    const topicErrors = reactive<Record<string, string | null>>({});

    // Reading, decompressing and decoding the file all happen in a worker;
    // this thread only receives decoded messages. Started on the first file.
    let client: PreviewClient | undefined;
    const getClient = (): PreviewClient => (client ??= new PreviewClient());
    if (getCurrentScope()) {
        onScopeDispose(() => {
            client?.dispose();
            client = undefined;
        });
    }
    /** Counts `init` calls, so a slow one cannot replace a newer file. */
    let generation = 0;
    let costModels: Record<string, SampleCostModel | null> = {};
    /** Whether the open file's reader honors `ReadOptions.window`. */
    let supportsWindow = false;
    const dbSchema = ref<string | null>(null);
    // Holds bigints and large maps that nothing mutates, so it is not made
    // deeply reactive.
    const insights = shallowRef<RecordingInsights | null>(null);
    const abortControllers = new Map<string, AbortController>();
    const windowControllers = new Map<string, AbortController>();
    const rangeControllers = new Map<string, AbortController>();
    const topicIndexes = shallowRef<Record<string, TopicIndex>>({});
    const sampleCosts = new Map<string, number | undefined>();

    // Priced here from the model the worker sent when the file opened, so
    // the topic table can search strides synchronously.
    function sampleCost(topicName: string, stride: number): number | undefined {
        if (!isReaderReady.value) return undefined;
        const model = costModels[topicName];
        if (!model) return undefined;
        const key = `${topicName}\u0000${String(stride)}`;
        let cost = sampleCosts.get(key);
        if (cost === undefined) {
            cost = sampleCostOf(model, stride);
            sampleCosts.set(key, cost);
        }
        return cost;
    }

    function cancelTopic(topicName: string): void {
        if (queued.delete(topicName)) topicLoadingState[topicName] = false;
        windowControllers.get(topicName)?.abort();
        windowControllers.delete(topicName);
        if (rangeControllers.has(topicName)) {
            rangeControllers.get(topicName)?.abort();
            rangeControllers.delete(topicName);
            topicLoadingState[topicName] = abortControllers.has(topicName);
        }
        const controller = abortControllers.get(topicName);
        if (controller) {
            controller.abort();
            abortControllers.delete(topicName);
            topicLoadingState[topicName] = false;
        }
    }

    function reset(): void {
        // Whatever file is still opening is not wanted any more
        generation++;
        // Readiness belongs to the file that was loaded, so it has to clear
        // too: callers use it to decide whether a preview still needs loading.
        isReaderReady.value = false;
        readerError.value = null;
        openProgress.value = null;
        opening = undefined;
        queued.clear();
        dbSchema.value = null;
        insights.value = null;
        costModels = {};
        topicIndexes.value = {};
        supportsWindow = false;
        // The worker would otherwise keep the old file's index and caches
        // until the next file opens, or forever if none does.
        client?.close();
        for (const controller of [
            ...abortControllers.values(),
            ...windowControllers.values(),
            ...rangeControllers.values(),
        ]) {
            controller.abort();
        }
        abortControllers.clear();
        windowControllers.clear();
        rangeControllers.clear();
        sampleCosts.clear();
        // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
        for (const k of Object.keys(topicPreviews)) delete topicPreviews[k];

        for (const k of Object.keys(topicLoadingState)) {
            // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
            delete topicLoadingState[k];
        }
    }

    async function init(
        url: string,
        type: 'mcap' | 'rosbag' | 'db3',
    ): Promise<void> {
        // Loads asked for while the page fetched the link are for this file
        const waiting = [...queued];
        reset();
        // Clear previous errors on new file load
        // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
        for (const k of Object.keys(topicErrors)) delete topicErrors[k];

        const current = ++generation;
        const opened: Promise<void> = openFile(url, type, current).finally(
            () => {
                if (opening === opened) opening = undefined;
            },
        );
        opening = opened;
        for (const [topicName, options] of waiting) {
            void fetchTopicMessages(topicName, options);
        }
        await opened;
    }

    async function openFile(
        url: string,
        type: 'mcap' | 'rosbag' | 'db3',
        current: number,
    ): Promise<void> {
        try {
            const opened = await getClient().open(
                { url, kind: type },
                (loaded, total) => {
                    if (current === generation) {
                        openProgress.value = { loaded, total };
                    }
                },
            );
            if (current !== generation) return;
            openProgress.value = null;
            if (type === 'db3') dbSchema.value = opened.schema;
            costModels = opened.sampleCostModels;
            topicIndexes.value = opened.topicIndexes;
            supportsWindow = opened.supportsWindow;
            insights.value = opened.insights;
            isReaderReady.value = true;
        } catch (error: unknown) {
            if (current !== generation) return;
            openProgress.value = null;
            console.error('Preview init failed:', error);
            readerError.value =
                error instanceof Error ? error.message : String(error);
        }
    }

    /**
     * Fetches messages for a topic.
     * Uses streaming to populate the array as data arrives.
     */
    async function fetchTopicMessages(
        topicName: string,
        options?: FetchOptions,
    ): Promise<void> {
        // The file has not started opening yet: show the topic loading, and
        // let `init` start the read.
        if (!isReaderReady.value && !opening) {
            // The file failed to open: show that on the topic instead of a
            // spinner, since nothing would read the queued topic.
            if (readerError.value !== null) {
                topicLoadingState[topicName] = false;
                topicErrors[topicName] = readerError.value;
                return;
            }
            queued.set(topicName, options);
            topicLoadingState[topicName] = true;
            topicErrors[topicName] = null;
            return;
        }

        // Cancel any existing request for this topic
        cancelTopic(topicName);

        const controller = new AbortController();
        abortControllers.set(topicName, controller);

        topicLoadingState[topicName] = true;
        topicErrors[topicName] = null;

        // Expanded while the file still opens: show it loading, and read
        // once the file is open. Collapsing meanwhile aborts the controller.
        if (!isReaderReady.value) {
            const current = generation;
            await opening;
            if (controller.signal.aborted || current !== generation) return;
            // Read through a call: the check above narrowed it to false
            if (!isReady()) {
                topicLoadingState[topicName] = false;
                abortControllers.delete(topicName);
                topicErrors[topicName] = readerError.value;
                return;
            }
        }
        if (!client) return;

        const limit = options?.limit ?? 10;
        const append = options?.append ?? false;
        const stride = options?.stride ?? 1;
        const progressive = options?.progressive ?? false;
        const merge = options?.merge ?? false;
        const readOptions: WireReadOptions = { stride, progressive };
        if (options?.totalMessages !== undefined) {
            readOptions.totalMessages = options.totalMessages;
        }

        let startTime: bigint | undefined;

        if (append) {
            // Calculate start time from the last message
            const currentMessages = topicPreviews[topicName];
            if (currentMessages && currentMessages.length > 0) {
                // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
                const lastMessage = currentMessages.at(-1);
                // Add 1ns to avoid duplicate of the last message
                // eslint-disable-next-line @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-member-access
                startTime = BigInt(lastMessage.logTime) + 1n;
            }
        } else if (!merge) {
            // Reset the array so it can be filled from scratch
            topicPreviews[topicName] = [];
        }

        // When merging, do not decode messages that are already loaded
        if (merge) {
            readOptions.skipTimes = BigInt64Array.from(
                (topicPreviews[topicName] ?? []) as TimedMessage[],
                (message) => message.logTime,
            );
        }

        // Read front to back from the topic's start, so a message's place in
        // the array is its position in the topic.
        const inOrder = stride === 1 && !progressive && !merge;
        const batcher = createMessageBatcher(
            (batch) => {
                const merged = mergeBatch(
                    // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
                    topicPreviews[topicName] ?? [],
                    batch,
                    merge,
                );
                topicPreviews[topicName] = inOrder
                    ? numberInOrder(merged)
                    : merged;
            },
            () => controller.signal.aborted,
        );

        try {
            // Messages arrive in batches and populate the reactive array as
            // they come, for immediate UI feedback.
            await client.read(
                startTime === undefined
                    ? { topic: topicName, limit, options: readOptions }
                    : {
                          topic: topicName,
                          limit,
                          startTime,
                          options: readOptions,
                      },
                (messages) => {
                    if (controller.signal.aborted) return;
                    // Use markRaw to prevent deep reactivity overhead
                    for (const message of messages) {
                        batcher.add(markRaw(message));
                    }
                },
                controller.signal,
            );
        } catch (error: unknown) {
            if (controller.signal.aborted) return; // Ignore abort errors

            console.error(`Error reading ${topicName}`, error);
            // Don't necessarily clear previews on error, we might have partial data
            // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
            if (!topicPreviews[topicName]) topicPreviews[topicName] = [];

            topicErrors[topicName] =
                error instanceof Error ? error.message : String(error);
        } finally {
            if (controller.signal.aborted) {
                batcher.cancel();
            } else {
                batcher.flush();
                abortControllers.delete(topicName);
                topicLoadingState[topicName] = rangeControllers.has(topicName);
            }
        }
    }

    async function fetchTopicRange(
        topicName: string,
        request: RangeRequest,
    ): Promise<void> {
        const index = topicIndexes.value[topicName];
        const loaded = (topicPreviews[topicName] ?? []) as TimedMessage[];

        // Without an index (or a reader for parts), read on from the last
        // loaded message until the request is covered.
        if (!client || !isReaderReady.value || !supportsWindow || !index) {
            const wanted =
                request.indexRange?.end ?? loaded.length + (request.limit ?? 0);
            if (wanted <= loaded.length || abortControllers.has(topicName)) {
                return;
            }
            await fetchTopicMessages(topicName, {
                limit: wanted - loaded.length,
                append: loaded.length > 0,
            });
            return;
        }

        const options: WireReadOptions = {};
        if (request.indexRange && index.exact) {
            options.indexRange = request.indexRange;
        } else if (request.window) {
            options.window = request.window;
        } else if (request.indexRange) {
            // Positions are estimates: read the chunks that hold them
            const window = windowOfPositions(index, request.indexRange);
            if (!window) return;
            options.window = window;
        } else {
            return;
        }

        rangeControllers.get(topicName)?.abort();
        const controller = new AbortController();
        rangeControllers.set(topicName, controller);
        topicLoadingState[topicName] = true;
        topicErrors[topicName] = null;

        const retain = request.retain;
        if (retain) {
            const kept = retainAround(loaded, retain.around, retain.max);
            if (kept.length !== loaded.length) topicPreviews[topicName] = kept;
        }
        // Messages loaded already are not decoded a second time. Exact
        // positions tell apart messages that share a log time.
        const present = (topicPreviews[topicName] ?? []) as TimedMessage[];
        if (options.indexRange) {
            options.skipIndexes = Uint32Array.from(
                present.filter((message) => message.index !== undefined),
                (message) => message.index ?? 0,
            );
        } else {
            options.skipTimes = BigInt64Array.from(
                present,
                (message) => message.logTime,
            );
        }

        const batcher = createMessageBatcher(
            (batch) => {
                const merged = mergeBatch(
                    // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
                    topicPreviews[topicName] ?? [],
                    batch,
                    true,
                );
                topicPreviews[topicName] = retain
                    ? retainAround(merged, retain.around, retain.max)
                    : merged;
            },
            () => controller.signal.aborted,
        );

        try {
            await client.read(
                {
                    topic: topicName,
                    limit: request.limit ?? Number.MAX_SAFE_INTEGER,
                    options,
                },
                (messages: LogMessage[]) => {
                    if (controller.signal.aborted) return;
                    for (const message of messages) {
                        batcher.add(markRaw(message));
                    }
                },
                controller.signal,
            );
        } catch (error: unknown) {
            // What is loaded stays on screen; the next request tries again
            if (!controller.signal.aborted) {
                console.warn(`Error reading part of ${topicName}`, error);
                if (loaded.length === 0) {
                    topicErrors[topicName] =
                        error instanceof Error ? error.message : String(error);
                }
            }
        } finally {
            if (controller.signal.aborted) {
                batcher.cancel();
            } else {
                batcher.flush();
                rangeControllers.delete(topicName);
                topicLoadingState[topicName] = abortControllers.has(topicName);
            }
        }
    }

    async function fetchTopicWindow(
        topicName: string,
        from: bigint,
        until: bigint,
        playhead: bigint,
        onFailed?: () => void,
    ): Promise<void> {
        // Formats without windowed reads would read the whole topic each time
        if (!client || !isReaderReady.value || !supportsWindow) return;
        windowControllers.get(topicName)?.abort();
        const controller = new AbortController();
        windowControllers.set(topicName, controller);

        // Drop full-rate frames the playhead has left behind; the sample
        // across the recording stays
        const keepFrom = playhead - WINDOW_KEEP_BEHIND_NS;
        const current = (topicPreviews[topicName] ?? []) as PreviewMessage[];
        const kept = current.filter(
            (message) =>
                !message.dense ||
                (message.logTime >= keepFrom && message.logTime < until),
        );
        if (kept.length !== current.length) topicPreviews[topicName] = kept;

        const batcher = createMessageBatcher(
            (batch) => {
                topicPreviews[topicName] = mergeBatch(
                    // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
                    topicPreviews[topicName] ?? [],
                    batch,
                    true,
                );
            },
            () => controller.signal.aborted,
        );

        try {
            await client.read(
                {
                    topic: topicName,
                    limit: Number.MAX_SAFE_INTEGER,
                    options: {
                        window: { start: from, end: until },
                        skipTimes: BigInt64Array.from(
                            kept,
                            (message) => message.logTime,
                        ),
                    },
                },
                (messages: LogMessage[]) => {
                    if (controller.signal.aborted) return;
                    for (const message of messages) {
                        batcher.add(markRaw({ ...message, dense: true }));
                    }
                },
                controller.signal,
            );
        } catch (error: unknown) {
            // The sample stays usable, playback just shows fewer frames
            if (!controller.signal.aborted) {
                console.warn(`Error reading ${topicName} ahead`, error);
                onFailed?.();
            }
        } finally {
            if (controller.signal.aborted) {
                batcher.cancel();
            } else {
                batcher.flush();
                windowControllers.delete(topicName);
            }
        }
    }

    return {
        isReaderReady,
        readerError,
        openProgress,
        topicPreviews,
        topicLoadingState,
        topicErrors,
        dbSchema,
        insights,
        readAttachment: (index: number): Promise<Uint8Array | undefined> =>
            client?.readAttachment(index) ?? Promise.resolve(undefined),
        readMetadata: (): Promise<RecordingMetadata[]> =>
            client?.readMetadata() ?? Promise.resolve([]),
        init,
        fetchTopicMessages,
        formatPayload,
        cancelTopic,
        sampleCost,
        topicIndexes,
        fetchTopicRange,
        fetchTopicWindow,
        reset,
    };
}
