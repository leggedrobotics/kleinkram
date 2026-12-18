<template>
    <div class="time-reference-viewer">
        <div class="bg-white rounded-borders border-color">
            <div class="row justify-between items-center q-pa-md border-bottom">
                <div class="row items-center q-gutter-x-sm">
                    <q-badge color="cyan-1" text-color="cyan-9">
                        {{ timeline.total.toLocaleString() }} events
                    </q-badge>
                    <div class="text-caption text-grey-7">
                        Source: {{ uniqueSources }}
                    </div>
                </div>
                <q-btn
                    aria-label="Copy JSON"
                    icon="sym_o_content_copy"
                    flat
                    round
                    dense
                    size="sm"
                    color="grey-7"
                    @click="copyRaw"
                >
                    <q-tooltip>Copy JSON</q-tooltip>
                </q-btn>
            </div>

            <LazyMessageList
                :timeline="timeline"
                :messages="messages"
                :is-loading="isLoading"
                :item-size="150"
                unit="Event"
                @load-range="loadRange"
            >
                <template #default="{ message: msg }">
                    <q-item class="q-py-md lazy-row">
                        <q-item-section>
                            <div class="row items-center q-mb-sm">
                                <q-badge
                                    outline
                                    color="primary"
                                    :label="msg.data.source || 'Unknown source'"
                                    class="q-mr-sm"
                                />
                                <div class="text-caption text-grey-6 font-mono">
                                    Seq: {{ msg.data.header.seq }}
                                </div>
                            </div>

                            <div class="row q-col-gutter-md">
                                <div
                                    :class="
                                        hasContext
                                            ? 'col-12 col-sm-6'
                                            : 'col-12'
                                    "
                                >
                                    <div
                                        class="text-caption text-weight-bold text-grey-8 q-mb-xs"
                                    >
                                        Reference time (payload)
                                    </div>
                                    <div
                                        class="bg-cyan-1 q-pa-sm rounded-borders"
                                    >
                                        <div
                                            class="text-body2 text-weight-medium"
                                        >
                                            {{
                                                formatFullDate(
                                                    msg.data.time_ref,
                                                )
                                            }}
                                        </div>
                                        <div
                                            class="text-caption text-grey-7 font-mono"
                                        >
                                            {{ msg.data.time_ref.sec }}.{{
                                                String(
                                                    msg.data.time_ref.nsec,
                                                ).padStart(9, '0')
                                            }}
                                        </div>
                                    </div>
                                </div>

                                <div v-if="hasContext" class="col-12 col-sm-6">
                                    <div
                                        class="text-caption text-weight-bold text-grey-8 q-mb-xs"
                                    >
                                        Header stamp (context)
                                    </div>
                                    <div
                                        class="bg-grey-2 q-pa-sm rounded-borders"
                                    >
                                        <div class="text-body2 text-grey-9">
                                            {{
                                                formatFullDate(
                                                    msg.data.header.stamp,
                                                )
                                            }}
                                        </div>
                                        <div
                                            class="text-caption text-grey-6 font-mono"
                                        >
                                            {{ msg.data.header.stamp.sec }}.{{
                                                String(
                                                    msg.data.header.stamp.nsec,
                                                ).padStart(9, '0')
                                            }}
                                        </div>
                                    </div>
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
import { copyToClipboard as quasarCopy } from 'quasar';
import type { RangeRequest } from 'src/composables/use-rosmsg-preview';
import { notify } from 'src/services/notify';
import { computed } from 'vue';
import LazyMessageList from './timeline/lazy-message-list.vue';
import type { TopicTimeline } from './timeline/topic-timeline';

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

// --- Computed ---
const uniqueSources = computed(() => {
    const sources = new Set(
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return
        properties.messages.map((m) => m.data.source ?? 'Unknown'),
    );
    return [...sources].join(', ');
});

const hasContext = computed(() => {
    return properties.messages.some((message) => {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
        const stamp = message.data.header?.stamp;
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        return stamp && (stamp.sec !== 0 || stamp.nsec !== 0);
    });
});

// --- Formatters ---
const formatFullDate = (timeObject: { sec: number; nsec: number }) => {
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    if (!timeObject || (timeObject.sec === 0 && timeObject.nsec === 0))
        return '0 (not set)';
    const millis = timeObject.sec * 1000 + timeObject.nsec / 1_000_000;
    return new Date(millis).toISOString().replace('T', ' ').replace('Z', '');
};

async function copyRaw(): Promise<void> {
    await quasarCopy(JSON.stringify(properties.messages, null, 2));
    notify.success('Data copied');
}
</script>

<style scoped>
.lazy-row {
    border-bottom: 1px solid #e0e0e0;
}
.border-color {
    border: 1px solid #e0e0e0;
}
.border-bottom {
    border-bottom: 1px solid #e0e0e0;
}
.font-mono {
    font-family: 'Roboto Mono', monospace;
}
</style>
