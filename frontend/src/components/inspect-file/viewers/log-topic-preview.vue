<template>
    <div class="log-topic-preview">
        <div
            v-if="entries.length > 0"
            ref="list"
            class="log-topic-preview__list"
            @scroll.passive="loadIfAtEnd"
        >
            <div
                v-for="(entry, index) in entries"
                :key="index"
                class="log-entry"
                :class="entry.kind ? `log-entry--${entry.kind}` : undefined"
            >
                <div class="log-entry__time">
                    {{ entry.time === undefined ? '—' : clock(entry.time) }}
                </div>
                <div class="log-entry__body">
                    <div v-if="entry.fields" class="log-entry__fields">
                        <span
                            v-for="[name, value] in entry.fields"
                            :key="name"
                            class="log-entry__field"
                        >
                            <span class="text-grey-7">{{ name }}</span>
                            {{ value }}
                        </span>
                    </div>
                    <div v-if="entry.text" class="log-entry__text">
                        {{ entry.text }}
                    </div>
                    <div
                        v-else-if="entry.hex"
                        class="log-entry__text text-grey-8"
                    >
                        {{ entry.hex }} …
                    </div>
                </div>
            </div>
        </div>

        <div
            v-if="failed"
            class="q-pa-sm text-negative row items-center q-gutter-x-xs"
        >
            <q-icon name="sym_o_warning" />
            <span>The log could not be read.</span>
        </div>

        <div
            class="row items-center justify-between q-mt-sm text-caption text-grey-7"
        >
            <span class="row items-center">
                <q-spinner v-if="isLoading" size="14px" class="q-mr-sm" />
                {{ formatCount(entries.length) }} of
                {{ formatCount(count) }}
                <template v-if="!done">
                    · read {{ formatSize(scanned) }} of {{ formatSize(size)
                    }}<template v-if="!isLoading"
                        >, scroll down to load more</template
                    >
                </template>
            </span>
            <q-btn
                v-if="failed"
                flat
                dense
                no-caps
                color="primary"
                label="Retry"
                @click="loadMore"
            />
        </div>
    </div>
</template>

<script setup lang="ts">
import { formatSize as formatSizeWithUnit } from 'src/services/general-formatting';
import { LogEntry, LogTopicCursor } from 'src/services/log-preview';
import { nextTick, onMounted, ref } from 'vue';

const properties = defineProps<{
    url: string;
    size: number;
    format: 'novatel' | 'text';
    topic: string;
    /** Messages of the topic in the whole file. */
    count: number;
}>();

/** Entries read per step. */
const PAGE = 50;
/** Distance from the end of the list, in pixels, at which the next step starts. */
const AHEAD_PX = 200;

const cursor = new LogTopicCursor(
    properties.url,
    properties.size,
    properties.format,
    properties.topic,
);
const entries = ref<LogEntry[]>([]);
const isLoading = ref(false);
const failed = ref(false);
const done = ref(false);
const scanned = ref(0);
const list = ref<HTMLElement | null>(null);

async function loadMore(): Promise<void> {
    if (isLoading.value) return;
    isLoading.value = true;
    failed.value = false;
    try {
        const page = await cursor.next(PAGE);
        entries.value = [...entries.value, ...page.entries];
        scanned.value = page.scanned;
        done.value = page.done;
    } catch (error) {
        console.error(error);
        failed.value = true;
    } finally {
        isLoading.value = false;
    }
    await nextTick();
    loadIfAtEnd();
}

/** Reads on while the end of the list is in view, until the list scrolls. */
function loadIfAtEnd(): void {
    if (isLoading.value || done.value || failed.value) return;
    const element = list.value;
    if (
        element &&
        element.scrollTop + element.clientHeight <
            element.scrollHeight - AHEAD_PX
    ) {
        return;
    }
    void loadMore();
}

onMounted(loadMore);

const pad = (value: number, length = 2): string =>
    String(value).padStart(length, '0');

/** Local wall-clock time with milliseconds, as the header shows dates. */
const clock = (time: number): string => {
    const date = new Date(time);
    return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
};

const formatCount = (value: number): string => value.toLocaleString('de-CH');
const formatSize = (bytes: number): string =>
    formatSizeWithUnit(bytes, 1000, 1);
</script>

<style scoped>
.log-topic-preview__list {
    max-height: var(--preview-stage-height, 480px);
    overflow: auto;
    background: #fff;
    border: 1px solid #e0e0e0;
    border-radius: 4px;
    font-family: 'Roboto Mono', monospace;
    font-size: 12px;
}

.log-entry {
    display: flex;
    gap: 12px;
    padding: 4px 10px 4px 7px;
    border-bottom: 1px solid #f2f2f2;
    border-left: 3px solid transparent;
}

.log-entry--FATAL,
.log-entry--ERROR {
    border-left-color: #c10015;
}

.log-entry--WARN {
    border-left-color: #f2c037;
}

.log-entry__time {
    flex: 0 0 auto;
    color: #8a8a8a;
}

.log-entry__body {
    flex: 1 1 auto;
    min-width: 0;
}

.log-entry__fields {
    display: flex;
    flex-wrap: wrap;
    gap: 2px 16px;
}

.log-entry__text {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
}

.log-entry__fields + .log-entry__text {
    margin-top: 2px;
    color: #757575;
}
</style>
