<template>
    <div class="viewer-layout">
        <div
            class="bg-white rounded-borders border-color q-pa-md transition-generic"
        >
            <div class="row justify-between items-center q-mb-md">
                <div v-if="!hideSummary" class="row items-center q-gutter-x-sm">
                    <q-badge color="blue-3" text-color="blue-9">
                        <q-icon
                            name="sym_o_timeline"
                            size="xs"
                            class="q-mr-xs"
                        />
                        {{ duration.toFixed(2) }}s
                    </q-badge>
                    <q-badge color="blue-1" text-color="blue-9">
                        {{ messages.length }} Messages
                    </q-badge>
                    <q-spinner-dots
                        v-if="isLoading"
                        color="primary"
                        size="1em"
                    />

                    <slot name="header-extra"></slot>
                </div>
                <q-space v-else />

                <div class="row items-center q-gutter-x-sm">
                    <slot name="header-actions"></slot>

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
            </div>

            <div
                v-if="messages.length === 0 && isLoading"
                class="row q-col-gutter-md"
            >
                <div class="col-12">
                    <div
                        class="skeleton-graph rounded-borders overflow-hidden relative-position"
                        style="height: 200px; border: 1px solid #eee"
                    >
                        <div class="absolute-full flex flex-center text-grey-4">
                            <q-spinner color="primary" size="2em" />
                        </div>
                    </div>
                </div>
            </div>

            <div
                v-else-if="messages.length === 0"
                class="text-center text-grey-5 q-pa-lg"
            >
                No data available
            </div>

            <div v-else class="content-wrapper">
                <slot></slot>
            </div>

            <div v-if="$slots.footer" class="q-mt-md">
                <slot name="footer"></slot>
            </div>
        </div>
    </div>
</template>

<script setup lang="ts">
import { copyToClipboard as quasarCopy } from 'quasar';
import { notify } from 'src/services/notify';
import { computed } from 'vue';

import type { BaseMessage } from './use-viewer';

const props = defineProps<{
    messages: BaseMessage[];
    totalCount: number;
    isLoading?: boolean;
    title?: string;
    /** For previews of one message at a time: no span or count to show. */
    hideSummary?: boolean;
    /** The message "Copy JSON" copies; the latest loaded one by default. */
    copyMessage?: BaseMessage | undefined;
}>();

const duration = computed(() => {
    if (props.messages.length < 2) return 0;
    const startObject = props.messages[0];
    const endObject = props.messages.at(-1);
    const start = startObject ? startObject.logTime : 0n;
    const end = endObject ? endObject.logTime : 0n;
    return Number(end - start) / 1_000_000_000;
});

// Helper to handle BigInt serialization
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const replacer = (_key: string, value: any) => {
    if (typeof value === 'bigint') {
        return value.toString();
    }
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return
    return value;
};

async function copyRaw(): Promise<void> {
    if (props.messages.length === 0) return;

    const message = props.copyMessage ?? props.messages.at(-1);
    if (!message) return;

    const dataToCopy = message.data === undefined ? message : message.data;

    await quasarCopy(JSON.stringify(dataToCopy, replacer, 2));
    notify.success(
        props.copyMessage ? 'Message copied' : 'Latest message copied',
    );
}
</script>

<style scoped>
.border-color {
    border: 1px solid #e0e0e0;
}
</style>
