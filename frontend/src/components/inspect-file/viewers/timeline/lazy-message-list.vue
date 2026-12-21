<template>
    <div class="lazy-message-list">
        <TopicScrubber
            v-if="randomAccess && timeline.total > 1 && !hideScrubber"
            class="lazy-message-list__scrubber"
            :timeline="timeline"
            :messages="messages"
            :position="firstVisible"
            :current="messageAt(firstVisible)"
            :is-pending="messageAt(firstVisible) === undefined"
            :unit="unit"
            @seek="scrollTo"
        />
        <q-virtual-scroll
            ref="scroller"
            class="lazy-message-list__rows"
            :style="{ maxHeight }"
            :items-size="rowCount"
            :items-fn="rowsFrom"
            :virtual-scroll-item-size="itemSize"
            :virtual-scroll-slice-size="30"
            @virtual-scroll="onVirtualScroll"
        >
            <template #default="{ item }: { item: Row }">
                <div :key="item.position" class="lazy-message-list__row">
                    <slot
                        v-if="item.message"
                        :message="item.message"
                        :position="item.position"
                    />
                    <div
                        v-else-if="item.position < knownCount"
                        class="lazy-message-list__placeholder"
                        :style="{ height: `${String(itemSize)}px` }"
                    >
                        <span
                            v-if="isUnavailable(item.position)"
                            class="text-caption text-grey-7"
                        >
                            Message {{ item.position + 1 }} could not be loaded.
                            Scroll to try again.
                        </span>
                        <template v-else>
                            <q-skeleton type="text" width="22%" />
                            <q-skeleton type="text" width="45%" />
                        </template>
                    </div>
                    <div
                        v-else
                        class="lazy-message-list__more text-caption text-grey-7"
                    >
                        <q-spinner size="14px" class="q-mr-sm" />
                        Loading
                    </div>
                </div>
            </template>
        </q-virtual-scroll>
    </div>
</template>

<script setup lang="ts" generic="T extends TimedMessage">
import type { QVirtualScroll } from 'quasar';
import type { RangeRequest } from 'src/composables/use-rosmsg-preview';
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import TopicScrubber from './topic-scrubber.vue';
import type { TimedMessage, TopicTimeline } from './topic-timeline';

/**
 * A list with a row for every message of a topic. Rows that scroll into view
 * are loaded; above it, the topic's scrubber jumps to any time. Topics that
 * can only be read front to back list what is loaded and load on when the
 * end of the list comes into view.
 */
const properties = withDefaults(
    defineProps<{
        timeline: TopicTimeline;
        /** Loaded messages, in time order. */
        messages: T[];
        /** Estimated height of a row in pixels, until it is measured. */
        itemSize?: number;
        /** Height of the list before it scrolls. */
        height?: number;
        /**
         * Pixels above the list within the preview's main area, taken off
         * --preview-stage-height when the preview sets it (fullscreen).
         */
        stageOffset?: number;
        /** What one message is called on the scrubber. */
        unit?: string;
        /** Messages loaded per request when reading front to back. */
        pageSize?: number;
        hideScrubber?: boolean;
        /** Whether a load of this topic is running. */
        isLoading?: boolean;
    }>(),
    {
        itemSize: 40,
        height: 480,
        stageOffset: 0,
        unit: 'Message',
        pageSize: 50,
        hideScrubber: false,
        isLoading: false,
    },
);

const emit = defineEmits<{ 'load-range': [request: RangeRequest] }>();

interface Row {
    position: number;
    message: T | undefined;
}

/** Messages kept around what is on screen; small ones keep many. */
const RETAINED_ROWS = 5000;
/**
 * Rows loaded beyond the visible ones, so scrolling on does not wait. Sparse
 * topics hold one message per chunk, so every row costs a round trip.
 */
const MARGIN = 10;

const scroller = ref<QVirtualScroll | null>(null);

const maxHeight = computed(
    () =>
        `calc(var(--preview-stage-height, ${String(properties.height + properties.stageOffset)}px) - ${String(properties.stageOffset)}px)`,
);

/** Rows can be addressed before they load: positions are exact. */
const randomAccess = computed(() => properties.timeline.index?.exact === true);

const byPosition = computed(() => {
    const map = new Map<number, T>();
    for (const [order, message] of properties.messages.entries()) {
        map.set(randomAccess.value ? (message.index ?? -1) : order, message);
    }
    return map;
});

const messageAt = (position: number): T | undefined =>
    byPosition.value.get(position);

/** Rows that stand for a message, loaded or not. */
const knownCount = computed(() =>
    randomAccess.value ? properties.timeline.total : properties.messages.length,
);

/** Read front to back, the list ends in a row that loads the next part. */
const rowCount = computed(() =>
    !randomAccess.value &&
    properties.messages.length < properties.timeline.total
        ? knownCount.value + 1
        : knownCount.value,
);

const rowsFrom = (from: number, size: number): Row[] =>
    Array.from({ length: Math.max(0, size) }, (_, offset) => ({
        position: from + offset,
        message: messageAt(from + offset),
    }));

const firstVisible = ref(0);
/** Rows on screen; none until the list reports them. */
let visible = { from: -1, to: -1 };

/**
 * The rows last asked for. Kept until the visible rows change, so a load that
 * fails or brings nothing for them is not asked for again and again.
 */
let requested: { start: number; end: number } | undefined;
let lastRequest = '';
/** Rows of the last request that its load left missing. */
const unavailable = ref<{ start: number; end: number }>();

const isUnavailable = (position: number): boolean =>
    unavailable.value !== undefined &&
    unavailable.value.start <= position &&
    position < unavailable.value.end;

const showVisible = (range: { from: number; to: number }): void => {
    if (range.from === visible.from && range.to === visible.to) return;
    visible = range;
    // A running load may cover the new rows; asking again would restart it
    if (!properties.isLoading) requested = undefined;
    lastRequest = '';
    unavailable.value = undefined;
    scheduleLoad();
};

const onVirtualScroll = (details: {
    index: number;
    from: number;
    to: number;
}): void => {
    firstVisible.value = details.index;
    showVisible({ from: details.from, to: details.to });
};

const requestVisible = (): void => {
    if (!randomAccess.value) {
        if (visible.to < properties.messages.length - 1) return;
        if (properties.messages.length >= properties.timeline.total) return;
        const end = Math.min(
            properties.timeline.total,
            properties.messages.length + properties.pageSize,
        );
        const key = `seq:${String(end)}`;
        if (key === lastRequest) return;
        // A reader without an index drops a request made during a read, so
        // it is asked for again when that read ends
        lastRequest = properties.isLoading ? '' : key;
        emit('load-range', { indexRange: { start: 0, end } });
        return;
    }

    const total = properties.timeline.total;
    let start = Math.max(0, visible.from - MARGIN);
    let end = Math.min(total, visible.to + 1 + MARGIN);
    while (start < end && messageAt(start)) start++;
    while (end > start && messageAt(end - 1)) end--;
    if (start >= end) return;
    if (requested && requested.start <= start && end <= requested.end) return;
    requested = { start, end };

    const request: RangeRequest = { indexRange: { start, end } };
    const middle = properties.messages.find(
        (message) => (message.index ?? -1) >= visible.from,
    );
    if (middle) request.retain = { around: middle.logTime, max: RETAINED_ROWS };
    emit('load-range', request);
};

let timer: ReturnType<typeof setTimeout> | undefined;
const scheduleLoad = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
        timer = undefined;
        requestVisible();
    }, 120);
};

watch(
    () => properties.isLoading,
    (loading) => {
        if (loading) return;
        if (randomAccess.value && requested) {
            let start = requested.start;
            let end = requested.end;
            while (start < end && messageAt(start)) start++;
            while (end > start && messageAt(end - 1)) end--;
            unavailable.value = start < end ? { start, end } : undefined;
        }
        // Rows that scrolled into view during the load may still be missing
        scheduleLoad();
    },
);

const scrollTo = (position: number): void => {
    firstVisible.value = position;
    scroller.value?.scrollTo(position, 'start-force');
    // Scrolling from code fires no `virtual-scroll` event
    const element = scroller.value?.$el as HTMLElement | undefined;
    const rows = Math.ceil(
        (element?.clientHeight ?? properties.height) / properties.itemSize,
    );
    showVisible({ from: position, to: position + rows });
};

defineExpose({ scrollTo });

onBeforeUnmount(() => {
    if (timer !== undefined) clearTimeout(timer);
});
</script>

<style scoped>
.lazy-message-list__scrubber {
    padding: 4px 8px;
    border-bottom: 1px solid #e0e0e0;
}

.lazy-message-list__rows {
    overflow-y: auto;
}

.lazy-message-list__placeholder {
    display: flex;
    align-items: center;
    gap: 16px;
    padding: 0 12px;
    border-bottom: 1px solid #f0f0f0;
}

.lazy-message-list__more {
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 12px;
}
</style>
