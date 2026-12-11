<template>
    <div class="json-log-viewer">
        <div class="bg-white rounded-borders border-color overflow-hidden">
            <LazyMessageList
                :timeline="timeline"
                :messages="messages"
                :is-loading="isLoading"
                :item-size="300"
                unit="Message"
                @load-range="loadRange"
            >
                <template #default="{ message: msg }">
                    <q-item class="q-py-md items-start lazy-row">
                        <q-item-section
                            side
                            :style="{ minWidth: $q.screen.xs ? '0' : '150px' }"
                        >
                            <div
                                class="text-caption text-weight-bold text-primary"
                            >
                                {{ clockWithMillis(msg.logTime) }}
                            </div>
                            <div class="text-caption text-grey-6">
                                {{ getByteSize(msg.data) }} bytes
                            </div>
                        </q-item-section>

                        <q-item-section>
                            <div class="relative-position group">
                                <div
                                    class="code-container bg-grey-1 q-pa-sm rounded-borders"
                                >
                                    <pre class="code-content">{{
                                        formatContent(msg.data)
                                    }}</pre>
                                </div>
                                <div
                                    class="absolute-top-right q-pa-xs opacity-0 group-hover:opacity-100 transition-opacity"
                                >
                                    <q-btn
                                        icon="sym_o_content_copy"
                                        flat
                                        round
                                        dense
                                        size="sm"
                                        color="grey-7"
                                        @click="() => copyToClipboard(msg.data)"
                                    >
                                        <q-tooltip>Copy raw JSON</q-tooltip>
                                    </q-btn>
                                </div>
                            </div>
                        </q-item-section>
                    </q-item>
                </template>
            </LazyMessageList>
        </div>
    </div>
</template>

<script setup lang="ts">
import { copyToClipboard as quasarCopy, useQuasar } from 'quasar';
import type { RangeRequest } from 'src/composables/use-rosmsg-preview';
import { notify } from 'src/services/notify';
import LazyMessageList from './timeline/lazy-message-list.vue';
import { clockWithMillis, type TopicTimeline } from './timeline/topic-timeline';

const $q = useQuasar();

defineProps<{
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    messages: any[];
    totalCount: number;
    timeline: TopicTimeline;
    isLoading: boolean;
    topicName: string;
}>();
const emit = defineEmits<{ 'load-range': [request: RangeRequest] }>();
const loadRange = (request: RangeRequest): void => {
    emit('load-range', request);
};

// --- Formatters ---

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const getByteSize = (data: any): number => {
    if (!data) return 0;
    if (data instanceof Uint8Array) return data.byteLength;
    return JSON.stringify(data, replacer).length;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const formatContent = (data: any): string => {
    if (data === null) return '[Empty]';
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
    if (data instanceof Uint8Array || data?.type === 'Buffer')
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/restrict-template-expressions
        return `[Binary Data] Size: ${data.byteLength ?? 0} bytes`;
    try {
        const jsonString = JSON.stringify(data, replacer, 2);
        return jsonString.length > 2000
            ? `${jsonString.slice(0, 2000)}\n... [Truncated]`
            : jsonString;
    } catch {
        return String(data);
    }
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const replacer = (_key: string, value: any) => {
    if (typeof value === 'bigint') {
        return value.toString();
    }
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return
    return Array.isArray(value) && value.length > 20
        ? // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
          `[Array(${value.length})]`
        : value;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function copyToClipboard(data: any): Promise<void> {
    await quasarCopy(JSON.stringify(data, replacer, 2));
    notify.success('Payload copied');
}
</script>

<style scoped>
.lazy-row {
    border-bottom: 1px solid #e0e0e0;
}
.border-color {
    border: 1px solid #e0e0e0;
}
.code-content {
    margin: 0;
    font-family: monospace;
    font-size: 11px;
    white-space: pre-wrap;
    word-break: break-all;
    color: #444;
}
.group:hover .opacity-0 {
    opacity: 1;
}
.opacity-0 {
    opacity: 0;
}
.transition-opacity {
    transition: opacity 0.2s ease;
}
</style>
