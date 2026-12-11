<template>
    <div class="string-viewer bg-white rounded-borders">
        <TopicScrubber
            v-if="showList && randomAccess"
            class="string-viewer__scrubber"
            :timeline="timeline"
            :messages="messages"
            :position="selectedPosition"
            :current="selected?.message"
            :is-pending="selectedPending"
            @seek="seek"
        />
        <div
            class="string-viewer__body"
            :class="{ 'string-viewer__body--single': !showList }"
        >
            <div v-if="showList" class="string-viewer__list">
                <div class="string-viewer__list-header">
                    <span>{{ listCaption }}</span>
                    <q-btn
                        aria-label="Copy all loaded messages as JSON"
                        icon="sym_o_content_copy"
                        flat
                        round
                        dense
                        size="sm"
                        color="grey-7"
                        @click="copyRaw"
                    >
                        <q-tooltip>Copy all loaded messages as JSON</q-tooltip>
                    </q-btn>
                </div>
                <LazyMessageList
                    ref="list"
                    class="string-viewer__rows"
                    role="listbox"
                    tabindex="0"
                    aria-label="Messages"
                    :timeline="timeline"
                    :messages="messages"
                    :is-loading="isLoading"
                    :item-size="38"
                    :height="436"
                    :stage-offset="44"
                    hide-scrubber
                    @load-range="loadRange"
                    @keydown.down.prevent="next"
                    @keydown.up.prevent="previous"
                >
                    <template #default="{ message, position }">
                        <div
                            :id="`string-message-${position}`"
                            role="option"
                            :aria-selected="position === selectedPosition"
                            class="string-viewer__row"
                            :class="{
                                'string-viewer__row--selected':
                                    position === selectedPosition,
                            }"
                            @click="() => select(position)"
                        >
                            <span>
                                #{{ position + 1 }} ·
                                {{ clockWithMillis(message.logTime) }}
                            </span>
                            <span class="string-viewer__muted">
                                {{ formatLength(message) }}
                            </span>
                        </div>
                    </template>
                </LazyMessageList>
            </div>

            <div
                v-if="selected"
                class="string-viewer__reader relative-position"
            >
                <PendingOverlay :show="selectedPending" />
                <div class="string-viewer__reader-header">
                    <div class="string-viewer__title">
                        <span class="font-mono ellipsis">
                            Message
                            {{
                                (selected.message.index ?? selectedPosition) + 1
                            }}
                            ·
                            {{ clockWithMillis(selected.message.logTime) }}
                        </span>
                        <q-badge
                            v-if="contentKind"
                            color="grey-3"
                            text-color="grey-9"
                        >
                            {{ contentKind }}
                        </q-badge>
                    </div>
                    <div class="row items-center no-wrap q-gutter-x-xs">
                        <q-btn
                            v-if="!selected.parsed.urdf"
                            flat
                            dense
                            no-caps
                            class="string-viewer__tool"
                            no-wrap
                            :class="{ 'string-viewer__tool--on': wrap }"
                            label="Wrap"
                            :icon-right="wrap ? 'sym_o_check' : undefined"
                            :aria-pressed="wrap"
                            @click="toggleWrap"
                        />
                        <q-btn
                            flat
                            dense
                            no-caps
                            class="string-viewer__tool string-viewer__tool--icon"
                            no-wrap
                            icon="sym_o_content_copy"
                            label="Copy"
                            aria-label="Copy message"
                            @click="copySelected"
                        />
                        <template v-if="timeline.total > 1">
                            <q-btn
                                flat
                                round
                                dense
                                size="sm"
                                color="grey-8"
                                icon="sym_o_chevron_left"
                                aria-label="Previous message"
                                :disable="selectedPosition === 0"
                                @click="previous"
                            />
                            <q-btn
                                flat
                                round
                                dense
                                size="sm"
                                color="grey-8"
                                icon="sym_o_chevron_right"
                                aria-label="Next message"
                                :disable="
                                    selectedPosition >= timeline.total - 1
                                "
                                @click="next"
                            />
                        </template>
                    </div>
                </div>

                <div class="string-viewer__content">
                    <UrdfView
                        v-if="selected.parsed.urdf"
                        :summary="selected.parsed.urdf"
                        :formatted="selected.parsed.formatted"
                        @copy="copyText"
                    />
                    <template v-else>
                        <div
                            v-if="selected.parsed.prefix"
                            class="string-viewer__text"
                            :class="{ 'string-viewer__text--nowrap': !wrap }"
                        >
                            {{ selected.parsed.prefix }}
                        </div>
                        <pre
                            v-if="selected.parsed.formatted"
                            class="string-viewer__text string-viewer__code"
                            :class="{ 'string-viewer__text--nowrap': !wrap }"
                            >{{ selected.parsed.formatted }}</pre>
                        <div
                            v-if="selected.parsed.suffix"
                            class="string-viewer__text"
                            :class="{ 'string-viewer__text--nowrap': !wrap }"
                        >
                            {{ selected.parsed.suffix }}
                        </div>
                        <div
                            v-if="selectedText === ''"
                            class="string-viewer__muted text-italic"
                        >
                            Empty string
                        </div>
                    </template>
                </div>
            </div>
        </div>
    </div>
</template>

<script setup lang="ts">
import { copyToClipboard as quasarCopy } from 'quasar';
import type { RangeRequest } from 'src/composables/use-rosmsg-preview';
import { notify } from 'src/services/notify';
import { computed, nextTick, ref, watch } from 'vue';
import type { UrdfSummary } from '../../../utils/urdf';
import { parseUrdf } from '../../../utils/urdf';
import xmlFormat from '../../../utils/xml-formatter';
import LazyMessageList from './timeline/lazy-message-list.vue';
import PendingOverlay from './timeline/pending-overlay.vue';
import TopicScrubber from './timeline/topic-scrubber.vue';
import {
    clockWithMillis,
    type TimedMessage,
    type TopicTimeline,
} from './timeline/topic-timeline';
import UrdfView from './urdf-view.vue';

const properties = defineProps<{
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    messages: any[];
    totalCount: number;
    topicName: string;
    timeline: TopicTimeline;
    isLoading: boolean;
}>();

const emit = defineEmits<{ 'load-range': [request: RangeRequest] }>();
const loadRange = (request: RangeRequest): void => {
    emit('load-range', request);
};

// --- JSON Logic ---

interface ParsedContent {
    prefix: string;
    formatted: string;
    suffix: string;
    isJson: boolean;
    isXml: boolean;
    /** Set when the XML is a URDF robot description. */
    urdf?: UrdfSummary;
}

// eslint-disable-next-line @typescript-eslint/naming-convention
const parseContent = (string_: string): ParsedContent => {
    if (!string_ || typeof string_ !== 'string') {
        return {
            prefix: string_ || '',
            formatted: '',
            suffix: '',
            isJson: false,
            isXml: false,
        };
    }

    // 1. Try full JSON first
    try {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        const object = JSON.parse(string_);
        return {
            prefix: '',
            formatted: JSON.stringify(object, null, 2),
            suffix: '',
            isJson: true,
            isXml: false,
        };
    } catch {
        // Continue to inline check
    }

    // 2. Try XML
    const trimmed = string_.trim();
    if (trimmed.startsWith('<') && trimmed.endsWith('>')) {
        try {
            const formatted = xmlFormat(string_);
            return {
                prefix: '',
                formatted,
                suffix: '',
                isJson: false,
                isXml: true,
            };
        } catch {
            // Continue to inline check
        }
    }

    // 3. Try to find JSON object/array substring
    // Look for first { or [ and last } or ]
    const firstBrace = string_.indexOf('{');
    const firstBracket = string_.indexOf('[');
    let start = -1;

    if (firstBrace !== -1 && firstBracket !== -1) {
        start = Math.min(firstBrace, firstBracket);
    } else if (firstBrace !== -1) {
        start = firstBrace;
    } else if (firstBracket !== -1) {
        start = firstBracket;
    }

    if (start === -1) {
        return {
            prefix: string_,
            formatted: '',
            suffix: '',
            isJson: false,
            isXml: false,
        };
    }

    // Find end
    const lastBrace = string_.lastIndexOf('}');
    const lastBracket = string_.lastIndexOf(']');
    let end = -1;

    if (lastBrace !== -1 && lastBracket !== -1) {
        end = Math.max(lastBrace, lastBracket);
    } else if (lastBrace !== -1) {
        end = lastBrace;
    } else if (lastBracket !== -1) {
        end = lastBracket;
    }

    if (end === -1 || end <= start) {
        return {
            prefix: string_,
            formatted: '',
            suffix: '',
            isJson: false,
            isXml: false,
        };
    }

    const potentialJson = string_.slice(start, end + 1);
    try {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        const object = JSON.parse(potentialJson);
        return {
            prefix: string_.slice(0, start),
            formatted: JSON.stringify(object, null, 2),
            suffix: string_.slice(end + 1),
            isJson: true,
            isXml: false,
        };
    } catch {
        return {
            prefix: string_,
            formatted: '',
            suffix: '',
            isJson: false,
            isXml: false,
        };
    }
};

// Parsed once per message list; the template reads it many times per render.
const parseEntry = (
    message: TimedMessage,
): { message: TimedMessage; parsed: ParsedContent } => {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
    const text = message.data.data;
    // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
    const parsed = parseContent(text);
    // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
    const urdf = parsed.isXml ? parseUrdf(text) : undefined;
    return { message, parsed: urdf ? { ...parsed, urdf } : parsed };
};

/** Rows can be addressed before they load: positions are exact. */
const randomAccess = computed(() => properties.timeline.index?.exact === true);

const messageAt = (position: number): TimedMessage | undefined =>
    randomAccess.value
        ? (properties.messages as TimedMessage[]).find(
              (message) => message.index === position,
          )
        : (properties.messages[position] as TimedMessage | undefined);

const selectedPosition = ref(0);
const wrap = ref(true);
const list = ref<{ scrollTo: (position: number) => void } | null>(null);

watch(
    () => properties.topicName,
    () => {
        selectedPosition.value = 0;
    },
);

/** The last message shown, kept while the one picked loads. */
const shown = ref<TimedMessage | undefined>();
watch(
    [selectedPosition, () => properties.messages.length],
    () => {
        const found = messageAt(selectedPosition.value);
        if (found) shown.value = found;
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        else shown.value ??= properties.messages[0];
    },
    { immediate: true },
);
const selectedPending = computed(
    () => messageAt(selectedPosition.value) === undefined,
);

// Only the message on screen is parsed: a topic can have thousands
const selected = computed(() =>
    shown.value ? parseEntry(shown.value) : undefined,
);

const selectedText = computed((): string => {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
    const text = selected.value?.message.data.data as string | undefined;
    return text ?? '';
});

const contentKind = computed(() => {
    const parsed = selected.value?.parsed;
    if (parsed?.urdf) return 'URDF';
    if (parsed?.isXml) return 'XML';
    if (parsed?.isJson) return 'JSON';
    return '';
});

const listCaption = computed(
    () => `${properties.timeline.total.toLocaleString()} messages`,
);

function select(position: number): void {
    selectedPosition.value = position;
}

function seek(position: number): void {
    select(position);
    list.value?.scrollTo(position);
}

function toggleWrap(): void {
    wrap.value = !wrap.value;
}

function next(): void {
    step(1);
}

function previous(): void {
    step(-1);
}

async function copySelected(): Promise<void> {
    await copyText(selectedText.value);
}

function step(delta: number): void {
    const target = selectedPosition.value + delta;
    if (target < 0 || target >= properties.timeline.total) return;
    select(target);
    void nextTick(() => {
        const row = document.querySelector(`#string-message-${String(target)}`);
        if (row) row.scrollIntoView({ block: 'nearest' });
        else list.value?.scrollTo(target);
    });
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const formatLength = (message: any): string => {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
    const text = message.data?.data as string | undefined;
    return `${(text?.length ?? 0).toLocaleString()} ch`;
};

async function copyRaw(): Promise<void> {
    await quasarCopy(
        JSON.stringify(
            properties.messages,
            (key, value) =>
                // eslint-disable-next-line @typescript-eslint/no-unsafe-return
                typeof value === 'bigint' ? value.toString() : value,
            2,
        ),
    );
    notify.success('Data copied');
}
async function copyText(text: string): Promise<void> {
    await quasarCopy(text);
    notify.success('Copied to clipboard');
}

const showList = computed(() => properties.timeline.total > 1);
</script>

<style scoped>
.string-viewer {
    border: 1px solid #e0e0e0;
    overflow: hidden;
}
.string-viewer__scrubber {
    padding: 4px 8px;
    border-bottom: 1px solid #e0e0e0;
}
.string-viewer__body {
    display: grid;
    grid-template-columns: minmax(200px, 280px) 1fr;
    height: var(--preview-stage-height, 480px);
}
.string-viewer__body--single {
    grid-template-columns: 1fr;
    height: auto;
    max-height: var(--preview-stage-height, 480px);
}
.string-viewer__list {
    display: flex;
    flex-direction: column;
    min-height: 0;
    border-right: 1px solid #e0e0e0;
    background: #f4f4f4;
}
.string-viewer__list-header,
.string-viewer__reader-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    min-height: 44px;
    padding: 4px 8px 4px 16px;
    border-bottom: 1px solid #e0e0e0;
    font-size: 0.8125rem;
}
.string-viewer__list-header {
    color: #525252;
}
.string-viewer__rows {
    flex: 1;
    overflow-y: auto;
    outline: none;
}
.string-viewer__rows:focus-visible {
    box-shadow: inset 0 0 0 2px #0f62fe;
}
.string-viewer__row {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    padding: 10px 16px;
    border-left: 3px solid transparent;
    font-family: 'Roboto Mono', monospace;
    font-size: 0.8125rem;
    color: #525252;
    cursor: pointer;
}
.string-viewer__row:hover {
    background: #e8e8e8;
}
.string-viewer__row--selected {
    border-left-color: #0f62fe;
    background: #fff;
    color: #161616;
}
.string-viewer__reader {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
}
.string-viewer__content {
    flex: 1;
    overflow: auto;
    padding: 16px;
}
.string-viewer__text {
    margin: 0;
    font-family: 'Roboto Mono', monospace;
    font-size: 0.8125rem;
    line-height: 1.6;
    color: #161616;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
}
.string-viewer__text--nowrap {
    white-space: pre;
    overflow-wrap: normal;
}
.string-viewer__code {
    margin: 8px 0;
    padding: 12px;
    background: #f4f4f4;
    border-radius: 4px;
}
.string-viewer__title {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    white-space: nowrap;
}
.string-viewer__tool {
    padding: 2px 8px;
    font-size: 0.8125rem;
    color: #393939;
}
.string-viewer__tool :deep(.q-icon) {
    font-size: 1rem;
}
.string-viewer__tool--on {
    color: #0f62fe;
}
.string-viewer__muted {
    color: #6f6f6f;
}
.font-mono {
    font-family: 'Roboto Mono', monospace;
}
@media (max-width: 599px) {
    .string-viewer__tool--icon :deep(.block) {
        /* Quasar's .block utility is !important */
        display: none !important;
    }
    .string-viewer__body:not(.string-viewer__body--single) {
        grid-template-columns: 1fr;
        grid-template-rows: 200px 1fr;
        height: 600px;
    }
    .string-viewer__list {
        border-right: none;
        border-bottom: 1px solid #e0e0e0;
    }
}
</style>
