<template>
    <section class="q-mb-lg">
        <h2 class="text-h5 text-md-h4 q-mt-none q-mb-md">Recording</h2>
        <dl class="recording-details bg-white rounded-borders">
            <template v-for="row in rows" :key="row.label">
                <dt>{{ row.label }}</dt>
                <dd :class="{ 'text-grey-7': row.muted }">
                    <div v-for="line in row.lines" :key="line">{{ line }}</div>
                </dd>
            </template>
        </dl>
    </section>
</template>

<script setup lang="ts">
import type { RecordingInsights } from 'src/services/decoding-strategies/recording-insights';
import {
    clockTime,
    formatSpan,
} from 'src/services/decoding-strategies/recording-insights';
import { formatSize } from 'src/services/general-formatting';
import { computed } from 'vue';

const properties = defineProps<{ insights: RecordingInsights }>();

interface Row {
    label: string;
    lines: string[];
    muted?: boolean;
}

const compression = (compressions: string[]): string => {
    const names = compressions.filter((name) => name !== 'none');
    if (names.length === 0) return 'Uncompressed';
    return compressions.includes('none')
        ? `${names.join(', ')} and uncompressed chunks`
        : names.join(', ');
};

const rows = computed<Row[]>(() => {
    const { library, profile, storage, coverage } = properties.insights;
    const list: Row[] = [
        { label: 'Written by', lines: [library || 'unknown'], muted: !library },
        { label: 'Profile', lines: [profile || 'not set'], muted: !profile },
    ];
    if (storage.chunkCount === 0) {
        list.push({ label: 'Chunks', lines: ['none'], muted: true });
    } else {
        const { compressedSize, uncompressedSize } = storage;
        const smaller = compressedSize > 0 && compressedSize < uncompressedSize;
        list.push(
            {
                label: 'Chunks',
                lines: [
                    `${storage.chunkCount.toLocaleString('en-US')} · ${compression(storage.compressions)}`,
                ],
            },
            {
                label: 'Chunk data',
                lines: [
                    smaller
                        ? `${formatSize(compressedSize)}, ${(uncompressedSize / compressedSize).toFixed(1)}× smaller than uncompressed`
                        : formatSize(uncompressedSize),
                ],
            },
        );
    }
    if (coverage) {
        list.push({
            label: 'Pauses',
            lines:
                coverage.pauses.length === 0
                    ? ['none']
                    : coverage.pauses.map(
                          (pause) =>
                              `${clockTime(coverage.startTime, pause.start)} · up to ${formatSpan(pause.end - pause.start)}`,
                      ),
            muted: coverage.pauses.length === 0,
        });
    }
    return list;
});
</script>

<style scoped>
.recording-details {
    display: grid;
    grid-template-columns: max-content minmax(0, 1fr);
    gap: 6px 32px;
    margin: 0;
    padding: 12px 16px;
    border: 1px solid #e0e0e0;
    font-size: 14px;
}

.recording-details dt {
    color: #6f6f6f;
}

.recording-details dd {
    margin: 0;
    overflow-wrap: anywhere;
}
</style>
