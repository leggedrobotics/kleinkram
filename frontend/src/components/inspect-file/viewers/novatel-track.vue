<template>
    <div class="novatel-track">
        <div
            v-if="summary === undefined && !failed"
            class="row items-center q-gutter-sm text-grey-7"
        >
            <q-spinner-dots size="1.5em" /> <span>Reading receiver log...</span>
        </div>

        <div v-else-if="failed || !summary" class="text-negative">
            <q-icon name="sym_o_warning" /> The receiver log could not be read.
        </div>

        <div
            v-else-if="summary.track.length === 0"
            class="text-center q-pa-xl bg-grey-1 rounded-borders text-grey-7 empty"
        >
            <q-icon name="sym_o_location_off" size="3em" class="q-mb-sm" />
            <div>No position with a fix in this log</div>
        </div>

        <template v-else>
            <TrackMap :points="summary.track" :height="520" />
            <div class="text-caption text-grey-7 q-mt-xs">
                {{ summary.trackSource }} ·
                {{ formatCoordinate(summary.track[0]?.lat) }},
                {{ formatCoordinate(summary.track[0]?.lon) }}
                <template v-if="trackLength > 0">
                    · {{ formatDistance(trackLength) }}
                </template>
                <template v-if="summary.truncated">
                    · sampled across the file
                </template>
            </div>
        </template>
    </div>
</template>

<script setup lang="ts">
import type { NovatelSummary } from 'src/services/log-preview';
import { computed } from 'vue';
import { trackLengthMeters } from './common/geo';
import TrackMap from './common/track-map.vue';

const properties = defineProps<{
    summary: NovatelSummary | undefined;
    failed: boolean;
}>();

const trackLength = computed(() =>
    trackLengthMeters(properties.summary?.track ?? []),
);

const formatCoordinate = (value: number | undefined): string =>
    value === undefined ? '' : value.toFixed(5);

const formatDistance = (meters: number): string =>
    meters >= 1000
        ? `${(meters / 1000).toFixed(2)} km`
        : `${meters.toFixed(0)} m`;
</script>

<style scoped>
.empty {
    border: 2px dashed #e0e0e0;
}
</style>
