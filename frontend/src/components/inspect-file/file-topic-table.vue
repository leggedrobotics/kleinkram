<template>
    <div class="file-topic-table">
        <div
            class="flex justify-between items-center q-mb-md file-topic-table__head"
        >
            <h2 class="text-h5 text-md-h4 q-my-none flex items-center">
                Messages
            </h2>
            <app-search-bar
                v-model="search"
                :placeholder="`Search ${labels?.search ?? 'topics'}...`"
                class="file-topic-table__search"
            />
        </div>

        <app-table
            table-id="file-topics"
            :rows="filteredTopics"
            :columns="columns"
            :loading="isLoading"
            row-key="name"
            flat
            bordered
            :sort-method="sortTopics"
        >
            <template #header-cell-coverage="props">
                <q-th :props="props">
                    Coverage
                    <q-icon
                        name="sym_o_info"
                        size="14px"
                        class="q-ml-xs cursor-help"
                    >
                        <q-tooltip max-width="320px">
                            Where the topic has data, in 20 slices of the
                            recording. Hatched: the recorder paused.
                        </q-tooltip>
                    </q-icon>
                    <div
                        v-if="stats"
                        class="row justify-between text-caption text-grey-7 coverage-axis"
                    >
                        <span>{{ clockTime(stats.startTime, 0) }}</span>
                        <span>
                            {{
                                clockTime(
                                    stats.startTime,
                                    stats.durationSeconds,
                                )
                            }}
                        </span>
                    </div>
                </q-th>
            </template>

            <template #header-cell-freq="props">
                <q-th :props="props">
                    {{ perMinute ? 'per min' : 'mean Hz' }}
                    <q-icon
                        name="sym_o_info"
                        size="14px"
                        class="q-ml-xs cursor-help"
                    >
                        <q-tooltip max-width="320px">
                            {{ meanHzHint }}
                        </q-tooltip>
                    </q-icon>
                </q-th>
            </template>

            <template #body="props">
                <q-tr
                    :key="props.key"
                    :props="props"
                    class="cursor-pointer hover:bg-grey-1"
                    @click="() => toggleExpand(props)"
                >
                    <q-td
                        v-for="col in props.cols"
                        :key="col.name"
                        :props="props"
                        :auto-width="col.name === 'expand'"
                    >
                        <template v-if="col.name === 'expand'">
                            <q-btn
                                round
                                flat
                                dense
                                :aria-label="
                                    props.expand
                                        ? 'Collapse topic preview'
                                        : 'Expand topic preview'
                                "
                                :icon="
                                    props.expand
                                        ? 'sym_o_expand_less'
                                        : 'sym_o_expand_more'
                                "
                                @click.stop="() => toggleExpand(props)"
                            />
                        </template>

                        <template v-else-if="col.name === 'name'">
                            <div class="topic-name">{{ col.value }}</div>
                            <div
                                v-if="$q.screen.xs && !hideType"
                                class="text-caption text-grey-7 topic-name"
                            >
                                {{ props.row.type }}
                            </div>
                        </template>

                        <template v-else-if="col.name === 'coverage'">
                            <TopicCoverageStrip
                                v-if="
                                    stats?.topics[props.row.name]?.covered
                                        .length
                                "
                                :stats="stats"
                                :topic="props.row.name"
                            />
                        </template>

                        <template v-else>
                            {{ col.value }}
                        </template>
                    </q-td>
                </q-tr>

                <!-- Without a key of its own, every expanded row gets the key 0
                     that Vue gives a v-if branch, and the rows are siblings -->
                <q-tr
                    v-if="props.expand"
                    :key="`${props.key}:expanded`"
                    :props="props"
                >
                    <q-td colspan="100%" class="q-pa-none">
                        <div class="q-pa-md topic-expanded">
                            <!-- Files without a ROS reader bring their own -->
                            <slot
                                v-if="$slots.preview"
                                name="preview"
                                :row="props.row"
                            />
                            <template v-else>
                                <q-btn-toggle
                                    v-if="definitionOf(props.row.name)"
                                    :model-value="viewOf(props.row.name)"
                                    :options="EXPANDED_VIEWS"
                                    unelevated
                                    no-caps
                                    dense
                                    padding="2px 12px"
                                    toggle-color="dark"
                                    class="q-mb-sm topic-expanded__toggle"
                                    @update:model-value="
                                        (view: ExpandedView) =>
                                            (expandedView[props.row.name] =
                                                view)
                                    "
                                />
                                <!-- eslint-disable vue/no-v-html -- the highlighter escapes its input -->
                                <pre
                                    v-if="
                                        viewOf(props.row.name) === 'definition'
                                    "
                                    class="topic-definition bg-white q-pa-md q-ma-none rounded-borders"
                                    v-html="definitionHtml(props.row.name)"
                                ></pre>
                                <!-- eslint-enable vue/no-v-html -->
                                <MessageViewer
                                    v-show="
                                        viewOf(props.row.name) === 'preview'
                                    "
                                    :topic-name="props.row.name"
                                    :message-type="props.row.type"
                                    :topic-message-count="props.row.nrMessages"
                                    :total-count="
                                        expectedCount(
                                            props.row,
                                            previews[props.row.name]?.length ??
                                                0,
                                            loadingState[props.row.name] ||
                                                false,
                                        )
                                    "
                                    :sample-stride="sampleStrideOf(props.row)"
                                    :timeline="timelines[props.row.name]"
                                    :can-refine="canRefineImage(props.row)"
                                    :messages="previews[props.row.name] || []"
                                    :is-loading="
                                        loadingState[props.row.name] || false
                                    "
                                    :error="topicErrors[props.row.name] || null"
                                    :open-progress="openProgress ?? null"
                                    :topic-size="props.row.size"
                                    :protocol="props.row.protocol"
                                    @load-required="() => loadSmart(props.row)"
                                    @load-more="() => refineImage(props.row)"
                                    @load-range="
                                        (request: RangeRequest) =>
                                            emit(
                                                'load-range',
                                                props.row.name,
                                                request,
                                            )
                                    "
                                    @load-window="
                                        (
                                            from: bigint,
                                            until: bigint,
                                            playhead: bigint,
                                            onFailed: () => void,
                                        ) =>
                                            emit(
                                                'load-window',
                                                props.row.name,
                                                from,
                                                until,
                                                playhead,
                                                onFailed,
                                            )
                                    "
                                    @pause-preview="
                                        () =>
                                            emit(
                                                'pause-preview',
                                                props.row.name,
                                            )
                                    "
                                />
                            </template>
                        </div>
                    </q-td>
                </q-tr>
            </template>
        </app-table>
    </div>
</template>

<script setup lang="ts">
import type { FileTopicStats } from '@kleinkram/shared';
import AppSearchBar from 'components/common/app-search-bar.vue';
import AppTable from 'components/common/app-table.vue';
import type { QTableColumn } from 'quasar';
import { useQuasar } from 'quasar';
import type {
    OpenProgressState,
    RangeRequest,
} from 'src/composables/use-rosmsg-preview';
import type { RecordingInsights } from 'src/services/decoding-strategies/recording-insights';
import { clockTime } from 'src/services/decoding-strategies/recording-insights';
import type { TopicIndex } from 'src/services/decoding-strategies/utilities';
import {
    escapeDefinition,
    highlightRosMessage,
    isRosMessageEncoding,
} from 'src/services/highlight-rosmsg';
import { computed, ref, useSlots, watch } from 'vue';
import {
    detectPreviewType,
    preloadViewers,
    PreviewType,
} from '../../services/message-factory';
import MessageViewer from './message-viewer.vue';
import TopicCoverageStrip from './topic-coverage-strip.vue';
import type { TopicTimeline } from './viewers/timeline/topic-timeline';

export interface TopicRow {
    name: string;
    type: string;
    nrMessages: number;
    size?: number;
    protocol?: string;
    /** Messages ÷ recording duration, stored with the topic. */
    frequency?: number | null;
    expand?: boolean;
}

const properties = defineProps<{
    topics: TopicRow[];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    previews: Record<string, any[]>;
    loadingState: Record<string, boolean>;
    topicErrors: Record<string, string | null>;
    isLoading: boolean;
    /** What the file's index says about the recording; MCAP only for now. */
    insights?: RecordingInsights | null;
    /** Span, rate and coverage per topic, stored or read live. */
    stats?: FileTopicStats | undefined;
    /**
     * Bytes a sampled read of a topic downloads at a given stride, when the
     * file format makes that differ from the messages' own size.
     */
    sampleCost?: (topic: string, stride: number) => number | undefined;
    /** Column names for files whose topics are something else, e.g. logs. */
    labels?: { name?: string; type?: string; search?: string };
    /** Every row has the same type, so the column says nothing. */
    hideType?: boolean;
    /** Rates per minute rather than per second, for rare events. */
    perMinute?: boolean;
    /** Download progress while a file that is read whole opens. */
    openProgress?: OpenProgressState | null;
    /** Per topic, which messages each chunk of the file holds. */
    topicIndexes?: Record<string, TopicIndex>;
}>();

const emit = defineEmits([
    'load-preview',
    'pause-preview',
    'resume-preview',
    'load-window',
    'load-range',
]);
const $q = useQuasar();
const slots = useSlots();
const search = ref('');

const filteredTopics = computed(() => {
    if (!search.value) return properties.topics;
    const s = search.value.toLowerCase();
    return properties.topics.filter(
        (t) =>
            t.name.toLowerCase().includes(s) ||
            t.type.toLowerCase().includes(s),
    );
});

const stats = computed(() => properties.stats);

/** Per topic, what its preview knows before loading any of it. */
const timelines = computed<Record<string, TopicTimeline>>(() => {
    const recording = stats.value;
    const end =
        recording === undefined
            ? undefined
            : recording.startTime +
              BigInt(Math.round(recording.durationSeconds * 1e9));
    return Object.fromEntries(
        properties.topics.map((row) => {
            const topicStats = recording?.topics[row.name];
            return [
                row.name,
                {
                    total: row.nrMessages,
                    start: recording?.startTime,
                    end,
                    covered: topicStats?.covered ?? [],
                    gaps: topicStats?.gaps ?? [],
                    index: properties.topicIndexes?.[row.name],
                },
            ];
        }),
    );
});

// Opening a topic must not wait for its viewer's chunk, and must not be the
// first to find out that a deployment replaced it. A preview passed in as a
// slot (logs) uses none of these viewers.
watch(
    () => properties.topics.map((topic) => topic.type),
    (types) => {
        if (!slots.preview) preloadViewers(types);
    },
    { immediate: true },
);

// Topics without per-topic statistics (db3 files, and bags until they are
// indexed) fall back to the rate stored with the topic. A single message has
// no rate.
const meanHzOf = (row: TopicRow): number | undefined => {
    const topicStats = stats.value?.topics[row.name];
    if (topicStats) return topicStats.meanHz;
    if (row.nrMessages <= 1 || !row.frequency) return undefined;
    return row.frequency;
};

// Files without per-topic statistics only have the whole-recording rate.
const meanHzHint = computed(() =>
    stats.value
        ? `Messages ÷ ${properties.perMinute ? 'minutes' : 'time'} from first to last seen. — for one-shot topics.`
        : 'Messages ÷ duration of the whole recording. — for single messages.',
);

const formatHz = (hz: number | undefined): string => {
    if (hz === undefined) return '—';
    return hz >= 10 ? hz.toFixed(1) : hz.toPrecision(2);
};

type ExpandedView = 'preview' | 'definition';
const EXPANDED_VIEWS: { label: string; value: ExpandedView }[] = [
    { label: 'Preview', value: 'preview' },
    { label: 'Definition', value: 'definition' },
];
const expandedView = ref<Record<string, ExpandedView>>({});
// The choice is kept per topic name, and a cached file can reuse this table
// for a recording whose topic of the same name has no text definition.
const viewOf = (topic: string): ExpandedView =>
    properties.insights?.schemasByTopic[topic]?.definition
        ? (expandedView.value[topic] ?? 'preview')
        : 'preview';
const definitionOf = (topic: string): string | undefined =>
    properties.insights?.schemasByTopic[topic]?.definition;
const definitionHtml = (topic: string): string => {
    const schema = properties.insights?.schemasByTopic[topic];
    if (schema?.definition === undefined) return '';
    return isRosMessageEncoding(schema.encoding)
        ? highlightRosMessage(schema.definition)
        : escapeDefinition(schema.definition);
};

const allColumns: QTableColumn[] = [
    {
        name: 'expand',
        label: '',
        field: '',
        align: 'center',
        sortable: false,
    },
    {
        name: 'name',
        label: 'Topic',
        field: 'name',
        align: 'left',
        sortable: true,
    },
    {
        name: 'type',
        label: 'Datatype',
        field: 'type',
        align: 'left',
        sortable: true,
    },
    {
        name: 'coverage',
        label: 'Coverage',
        field: 'name',
        align: 'left',
        sortable: false,
        headerStyle: 'width: 30%',
    },
    {
        name: 'count',
        label: 'Messages',
        field: 'nrMessages',
        format: (count: number | bigint | string): string =>
            Number(count).toLocaleString('de-CH'),
        align: 'right',
        classes: 'kk-num',
        headerClasses: 'kk-num',
        sortable: true,
    },
    {
        name: 'freq',
        label: 'mean Hz',
        field: (row: TopicRow) => {
            const hz = meanHzOf(row);
            return hz === undefined || !properties.perMinute ? hz : hz * 60;
        },
        format: (hz: number | undefined): string => formatHz(hz),
        sortable: true,
        align: 'right',
        classes: 'kk-num',
        headerClasses: 'kk-num',
    },
];

const valueOf = (column: QTableColumn, row: TopicRow): unknown =>
    typeof column.field === 'function'
        ? column.field(row)
        : (row as unknown as Record<string, unknown>)[column.field];

const compareValues = (a: unknown, b: unknown): number => {
    if (typeof a === 'string' && typeof b === 'string') {
        return a.localeCompare(b);
    }
    return Number(a) - Number(b);
};

/**
 * Sorts like QTable, except that rows without a value (a topic without a
 * rate) stay at the bottom in both directions. QTable's own sort puts them
 * first when ascending and reverses every comparison when descending.
 */
const sortTopics = (
    rows: readonly TopicRow[],
    sortBy: string,
    descending: boolean,
): readonly TopicRow[] => {
    const column = allColumns.find((each) => each.name === sortBy);
    if (!column) return rows;
    const direction = descending ? -1 : 1;
    return rows.toSorted((rowA, rowB) => {
        const a = valueOf(column, rowA);
        const b = valueOf(column, rowB);
        const aMissing = a === undefined || a === null;
        const bMissing = b === undefined || b === null;
        if (aMissing || bMissing) return Number(aMissing) - Number(bMissing);
        return compareValues(a, b) * direction;
    });
};

/**
 * Phones only have room for the topic and the message count; the datatype
 * is shown as a caption below the topic name instead of in its own column.
 */
const HIDDEN_COLUMNS_ON_PHONES = new Set(['type', 'freq']);

/**
 * The coverage strip needs room to be readable, and only exists for files
 * whose index could be read, so the column comes and goes with both.
 */
const columns = computed<QTableColumn[]>(() =>
    allColumns
        .filter((column) => {
            if (column.name === 'coverage') {
                return stats.value !== undefined && $q.screen.gt.sm;
            }
            if (column.name === 'type' && properties.hideType) return false;
            return !($q.screen.xs && HIDDEN_COLUMNS_ON_PHONES.has(column.name));
        })
        .map((column) => {
            const label =
                column.name === 'name'
                    ? properties.labels?.name
                    : column.name === 'type'
                      ? properties.labels?.type
                      : undefined;
            return label === undefined ? column : { ...column, label };
        }),
);

interface LoadPlan {
    /** Number of messages to keep in memory */
    limit: number;
    /** Keep only every n-th message (1 = every message) */
    stride: number;
    /** Whether the plan covers the whole topic (possibly sampled) */
    full: boolean;
    /**
     * Read the file coarse-to-fine instead of front-to-back. Wanted for
     * plots and image sequences, where a partial load should already span
     * the whole recording; unwanted for logs, which read top to bottom.
     * Defaults to `full`.
     */
    progressive?: boolean;
}

/**
 * Upper bound of messages kept for plot viewers. High-rate topics (e.g. a
 * 400 Hz odometry with >100k messages) are sampled down to this many
 * evenly spaced messages instead of being decoded in full, which would
 * exhaust browser memory.
 */
const MAX_PLOT_MESSAGES = 5000;

/**
 * Upper bound of log messages loaded in one go. Log payloads are small, so
 * this is about keeping the rendered list and the decode time bounded rather
 * than about memory; scrolling to the end loads the next part.
 */
const MAX_LOG_MESSAGES = 20_000;

/**
 * Upper bound of DiagnosticArray messages loaded in one go. Diagnostics are
 * published at ~1 Hz, so this covers over half an hour of recording; each
 * array carries every node's key/values, which makes them heavier than logs.
 */
const MAX_DIAGNOSTICS_MESSAGES = 2000;

/**
 * Previews that show a part of the topic and load the rest as the user
 * scrubs or scrolls to it, with the messages each starts with: one at a time
 * (point clouds, maps) or a first screen of a list.
 */
const LAZY_START: Partial<Record<PreviewType, number>> = {
    [PreviewType.POINT_CLOUD]: 4,
    [PreviewType.GRID_MAP]: 4,
    [PreviewType.ANYMAL_STATE]: 4,
    [PreviewType.PATH]: 4,
    [PreviewType.CAMERA_INFO]: 30,
    [PreviewType.TF]: 30,
    [PreviewType.STRING]: 60,
    [PreviewType.TIME_REFERENCE]: 30,
    [PreviewType.JSON]: 30,
};

/**
 * Image streams are shown as a sampled sequence covering the whole
 * recording. The initial sample is bounded by a frame count and by a byte
 * budget (raw images can be several MB each); each refinement halves the
 * sampling step, up to a hard frame cap.
 */
const INITIAL_IMAGE_FRAMES = 120;
const MAX_IMAGE_FRAMES = 2000;
const IMAGE_BYTE_BUDGET = 400 * 1024 * 1024;

/** Refinement level per image topic: each level halves the stride. */
const imageRefinement = ref<Record<string, number>>({});

/**
 * Stride of the frames actually requested per image topic. The plan is
 * recomputed as the frame size becomes known, so it can differ from what
 * was loaded; the viewer and the refinement go by what was loaded.
 */
const loadedImageStride = ref<Record<string, number>>({});

const PLOT_TYPES = new Set<PreviewType>([
    PreviewType.TWIST,
    PreviewType.TEMPERATURE,
    PreviewType.IMU,
    PreviewType.STATISTICS,
    PreviewType.ODOMETRY,
    PreviewType.POSE_STAMPED,
    PreviewType.TRANSFORM_STAMPED,
    PreviewType.NAV_SAT_FIX,
    PreviewType.POINT_STAMPED,
]);

/**
 * Bytes per frame of an image topic: from the topic size when the API
 * provides it, otherwise measured on the frames loaded so far (the first
 * sample is small, so its measurement bounds every refinement).
 */
const bytesPerImageFrame = (row: TopicRow): number => {
    if (row.size !== undefined && row.size > 0 && row.nrMessages > 0) {
        return row.size / row.nrMessages;
    }
    const loaded = properties.previews[row.name] ?? [];
    if (loaded.length === 0) return 0;
    let bytes = 0;
    let counted = 0;
    for (const message of loaded) {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
        const payload = message?.data?.data;
        if (payload instanceof Uint8Array) {
            bytes += payload.byteLength;
            counted++;
        } else if (Array.isArray(payload)) {
            bytes += payload.length;
            counted++;
        }
    }
    return counted > 0 ? bytes / counted : 0;
};

/**
 * Smallest stride whose sampled read fits the byte budget, measured by what
 * it downloads rather than by the frames' own size: a frame stored in a
 * compressed chunk costs the whole chunk, which in a recording with large
 * chunks is many frames' worth. Undefined when the format addresses frames
 * individually, so their size is the cost.
 */
const strideWithinFetchBudget = (row: TopicRow): number | undefined => {
    const cost = properties.sampleCost;
    if (!cost || row.nrMessages <= 0) return undefined;
    const fullCost = cost(row.name, 1);
    if (fullCost === undefined) return undefined;

    let low = Math.max(1, Math.ceil(row.nrMessages / MAX_IMAGE_FRAMES));
    let high = row.nrMessages;
    // The cost falls (almost) monotonically with the stride
    while (low < high) {
        const mid = Math.floor((low + high) / 2);
        if ((cost(row.name, mid) ?? 0) <= IMAGE_BYTE_BUDGET) high = mid;
        else low = mid + 1;
    }
    return low;
};

const imageStrideForLevel = (row: TopicRow, level: number): number => {
    const fetchStride = strideWithinFetchBudget(row);
    const bytesPerFrame = bytesPerImageFrame(row);

    if (fetchStride !== undefined) {
        // What is downloaded and what is kept in memory are separate limits:
        // raw frames in compressed chunks can take far more memory than
        // they cost to fetch. A compressed image is about as large as it was
        // to download, so it needs no guess before its size is known.
        const isCompressed = row.type.includes('CompressedImage');
        if (bytesPerFrame <= 0 && isCompressed) return fetchStride;
        return Math.max(fetchStride, memoryStride(row, level, bytesPerFrame));
    }
    return memoryStride(row, level, bytesPerFrame);
};

/** Stride that keeps the loaded frames within the memory budget. */
const memoryStride = (
    row: TopicRow,
    level: number,
    bytesPerFrame: number,
): number => {
    const framesWithinBudget =
        bytesPerFrame > 0
            ? Math.floor(IMAGE_BYTE_BUDGET / bytesPerFrame)
            : MAX_IMAGE_FRAMES;

    // Once the frame size is known, what the data actually costs decides the
    // stride rather than a fixed starting count: a compressed stream of a few
    // hundred frames fits the budget many times over and is shown whole, while
    // a raw stream of multi-megabyte frames is still sampled.
    //
    // Before the first frame arrives the size is unknown, and guessing
    // generously there could mean asking for gigabytes, so that pass stays
    // deliberately small and the next one widens on real numbers.
    const sizeKnown = bytesPerFrame > 0;
    const affordable = Math.min(MAX_IMAGE_FRAMES, framesWithinBudget);
    const targetFrames = Math.max(
        1,
        sizeKnown
            ? affordable
            : Math.min(affordable, INITIAL_IMAGE_FRAMES * 2 ** level),
    );
    return Math.max(1, Math.ceil(row.nrMessages / targetFrames));
};

const getImageLoad = (row: TopicRow): LoadPlan => {
    const stride = imageStrideForLevel(
        row,
        imageRefinement.value[row.name] ?? 0,
    );
    return { limit: Math.ceil(row.nrMessages / stride), stride, full: true };
};

/** Whether an image topic can still be refined with a smaller stride. */
const canRefineImage = (row: TopicRow): boolean => {
    const level = imageRefinement.value[row.name] ?? 0;
    const loaded =
        loadedImageStride.value[row.name] ?? imageStrideForLevel(row, level);
    return imageStrideForLevel(row, level + 1) < loaded;
};

/** Every n-th message the viewer holds (1 = all of them). */
const sampleStrideOf = (row: TopicRow): number =>
    loadedImageStride.value[row.name] ?? getSmartLoad(row).stride;

const getSmartLoad = (row: TopicRow): LoadPlan => {
    const type = detectPreviewType(row.type);

    // 0. Sampled sequence covering the whole recording (video)
    if (type === PreviewType.IMAGE) {
        return getImageLoad(row);
    }

    // 1. Full (sampled) Load for plot viewers
    if (PLOT_TYPES.has(type)) {
        const stride = Math.max(
            1,
            Math.ceil(row.nrMessages / MAX_PLOT_MESSAGES),
        );
        return {
            limit: Math.ceil(row.nrMessages / stride),
            stride,
            full: true,
        };
    }

    // 2. Whole topic, unsampled (ROS logs)
    // The log viewer filters client-side, so a partial load would silently
    // hide matches. Log messages are small, so the whole topic fits; very
    // long streams stop at the cap and load on as the user scrolls.
    if (type === PreviewType.ROS_LOG) {
        const limit = Math.min(row.nrMessages, MAX_LOG_MESSAGES);
        return {
            limit,
            stride: 1,
            full: limit === row.nrMessages,
            progressive: false,
        };
    }

    // 2. Whole topic, unsampled (diagnostics)
    // Health and transitions are replayed message by message, so sampling
    // would drop status changes. Read in order, capped like the logs.
    if (type === PreviewType.DIAGNOSTICS) {
        const limit = Math.min(row.nrMessages, MAX_DIAGNOSTICS_MESSAGES);
        return {
            limit,
            stride: 1,
            full: limit === row.nrMessages,
            progressive: false,
        };
    }

    // 3. Previews that load the parts on screen as they go (see LAZY_START)
    return { limit: row.nrMessages, stride: 1, full: false };
};

/**
 * Number of messages the viewer should expect once loading is done. For
 * sampled plot topics this is the sampled count while loading, and the
 * actual count once loading finished (sampling per chunk can differ from
 * the estimate by a few messages). Otherwise it is the topic size.
 */
const expectedCount = (
    row: TopicRow,
    loadedCount: number,
    isLoading: boolean,
): number => {
    const plan = getSmartLoad(row);
    if (!plan.full) return row.nrMessages;
    if (isLoading || loadedCount === 0) return plan.limit;
    return loadedCount;
};

const toggleExpand = (props: { row: TopicRow; expand: boolean }): void => {
    props.expand = !props.expand;
    if (props.expand) {
        const hasData =
            properties.previews[props.row.name] &&
            (properties.previews[props.row.name]?.length ?? 0) > 0;

        // Only fetch if no data exists (initial load). Sampled sequences
        // (images, plots) stay in memory while collapsed. A preview passed in
        // as a slot reads its own data.
        if (!hasData && !slots.preview) loadSmart(props.row);
    } else {
        emit('pause-preview', props.row.name);
    }
};

// Directly load specific count (Base function)
const loadData = (
    topic: string,
    count: number,
    append = false,
    stride = 1,
    progressive = false,
): void => {
    const row = properties.topics.find((x) => x.name === topic);
    emit('load-preview', topic, {
        limit: count,
        append,
        stride,
        progressive,
        totalMessages: row?.nrMessages,
    });
};

const loadSmart = (row: TopicRow): void => {
    const start = LAZY_START[detectPreviewType(row.type)];
    if (start !== undefined) {
        emit('load-range', row.name, {
            indexRange: { start: 0, end: Math.min(start, row.nrMessages) },
        } satisfies RangeRequest);
        return;
    }
    const plan = getSmartLoad(row);
    if (detectPreviewType(row.type) === PreviewType.IMAGE) {
        loadedImageStride.value[row.name] = plan.stride;
    }
    // Plot viewers show the whole recording: load it coarse-to-fine so the
    // full time range is visible early and refines as data streams in. Logs
    // opt out of that and stream in reading order instead.
    loadData(
        row.name,
        plan.limit,
        false,
        plan.stride,
        plan.progressive ?? plan.full,
    );
};

// Image streams: refine the sampled sequence with a smaller stride, keeping
// the frames already loaded.
const refineImage = (row: TopicRow): void => {
    if (detectPreviewType(row.type) === PreviewType.IMAGE) {
        if (!canRefineImage(row)) return;
        imageRefinement.value[row.name] =
            (imageRefinement.value[row.name] ?? 0) + 1;
        const plan = getImageLoad(row);
        loadedImageStride.value[row.name] = plan.stride;
        emit('load-preview', row.name, {
            limit: plan.limit,
            append: false,
            stride: plan.stride,
            progressive: true,
            merge: true,
            totalMessages: row.nrMessages,
        });
    }
};
</script>

<style scoped>
.file-topic-table {
    max-width: 100%;
}

/* Long topic names wrap instead of widening the table */
.topic-name {
    overflow-wrap: anywhere;
}

/* QTable keeps every cell on one line (its `wrap-cells` prop is off). The
   expanded viewer is a cell too, so without this its long values — the
   NavSatFix service list, for instance — run past the card instead of
   wrapping. Viewers that need unwrapped text set it on their own elements. */
.topic-expanded {
    white-space: normal;
}

.topic-expanded__toggle {
    border: 1px solid #ddd;
}

.topic-definition {
    max-height: 420px;
    overflow: auto;
    font-family: monospace;
    font-size: 13px;
    white-space: pre;
    border: 1px solid #e0e0e0;
}

/* Same muted palette as the action script viewer. */
.topic-definition :deep(.tok-comment) {
    color: #8a8a8a;
    font-style: italic;
}
.topic-definition :deep(.tok-string) {
    color: #0a7c4a;
}
.topic-definition :deep(.tok-keyword) {
    color: #0b5fa5;
    font-weight: 600;
}
.topic-definition :deep(.tok-builtin) {
    color: #7b4fb5;
}
.topic-definition :deep(.tok-number) {
    color: #b35c00;
}
.topic-definition :deep(.tok-def) {
    color: #a1237a;
    font-weight: 600;
}

.coverage-axis {
    font-weight: 400;
}

@media (max-width: 599px) {
    /* Title and search bar stack, the search bar takes the full width */
    .file-topic-table__head {
        flex-direction: column;
        align-items: stretch;
        gap: 8px;
    }

    .file-topic-table__search {
        width: 100%;
    }

    /* The expanded preview gets exactly the width of the table: a table
       cell otherwise grows to its content and pushes the row off screen */
    .topic-expanded {
        width: 0;
        min-width: 100%;
        padding: 8px 4px;
        overflow-x: hidden;
    }

    /* The topic column takes the remaining width; breaking anywhere keeps
       its minimum width tiny so the table can shrink to the phone width */
    :deep(.q-table) {
        width: 100%;
    }

    :deep(.q-table th:first-child),
    :deep(.q-table td:first-child:not([colspan])) {
        width: 44px;
        padding-left: 4px;
        padding-right: 4px;
    }

    :deep(.q-table th:nth-child(2)),
    :deep(.q-table td:nth-child(2)) {
        width: 100%;
        min-width: 0;
        white-space: normal;
        overflow-wrap: anywhere;
    }

    :deep(.q-table th:last-child),
    :deep(.q-table td:last-child:not([colspan])) {
        white-space: nowrap;
        text-align: right;
    }

    .topic-name {
        overflow-wrap: anywhere;
    }
}
</style>
