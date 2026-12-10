<template>
    <div class="gpx-attachment-view">
        <div v-if="!gpx" class="text-negative">
            <q-icon name="sym_o_warning" /> The GPX file could not be read.
        </div>
        <div
            v-else-if="gpx.points.length === 0"
            class="text-center q-pa-xl bg-white rounded-borders text-grey-7"
        >
            <q-icon name="sym_o_location_off" size="3em" class="q-mb-sm" />
            <div>No track, route or waypoint in this file</div>
        </div>
        <template v-else>
            <div class="row q-col-gutter-md q-mb-md">
                <div v-for="fact in facts" :key="fact.label" class="col-auto">
                    <div class="text-caption text-grey-7">{{ fact.label }}</div>
                    <div class="text-subtitle1 text-weight-medium">
                        {{ fact.value }}
                    </div>
                </div>
            </div>
            <TrackMap
                :points="gpx.points"
                :height="340"
                :highlight-index="hoveredIndex"
                @hover="onMapHover"
            />
            <SimpleTimeChart
                v-if="elevationSeries[0]?.data.length"
                title="Elevation (m)"
                :series="elevationSeries"
                :height="140"
                :start-time="startNanos"
                :highlight-time="hoveredTime"
                class="q-mt-md"
                @hover="onChartHover"
            />
        </template>
    </div>
</template>

<script setup lang="ts">
import { formatDuration } from 'src/services/date-formating';
import { parseGpx } from 'src/services/gpx';
import { computed, ref } from 'vue';
import { trackLengthMeters } from './viewers/common/geo';
import TrackMap from './viewers/common/track-map.vue';
import type { ChartSeries } from './viewers/simple-time-chart.vue';
import SimpleTimeChart from './viewers/simple-time-chart.vue';

const props = defineProps<{ xml: string }>();

const gpx = computed(() => parseGpx(props.xml));

const startMs = computed(() => gpx.value?.points.find((p) => p.time)?.time);
const startNanos = computed(() =>
    startMs.value === undefined
        ? undefined
        : BigInt(startMs.value) * 1_000_000n,
);

const formatDistance = (meters: number): string =>
    meters >= 1000
        ? `${(meters / 1000).toFixed(2)} km`
        : `${meters.toFixed(0)} m`;

const facts = computed(() => {
    const points = gpx.value?.points ?? [];
    const result = [
        { label: 'Points', value: points.length.toLocaleString('en-US') },
        { label: 'Length', value: formatDistance(trackLengthMeters(points)) },
    ];
    const times = points
        .map((p) => p.time)
        .filter((t): t is number => t !== undefined);
    const first = times[0];
    const last = times.at(-1);
    if (first !== undefined && last !== undefined && last > first) {
        result.push({
            label: 'Duration',
            value: formatDuration((last - first) / 1000),
        });
    }
    // A loop, since spreading a long track into Math.min overflows the stack.
    let lowest = Infinity;
    let highest = -Infinity;
    for (const point of points) {
        if (point.ele === undefined) continue;
        lowest = Math.min(lowest, point.ele);
        highest = Math.max(highest, point.ele);
    }
    if (lowest <= highest) {
        result.push({
            label: 'Elevation',
            value: `${lowest.toFixed(1)} – ${highest.toFixed(1)} m`,
        });
    }
    if (gpx.value && gpx.value.waypoints > 0) {
        result.push({
            label: 'Waypoints',
            value: gpx.value.waypoints.toLocaleString('en-US'),
        });
    }
    return result;
});

const elevationSeries = computed<ChartSeries[]>(() => {
    const start = startMs.value;
    const data =
        start === undefined
            ? []
            : (gpx.value?.points ?? []).flatMap((p) =>
                  p.time !== undefined && p.ele !== undefined
                      ? [{ time: (p.time - start) / 1000, value: p.ele }]
                      : [],
              );
    return [{ name: 'Elevation', color: '#0f62fe', data }];
});

const hoveredIndex = ref<number | null>(null);

const hoveredTime = computed(() => {
    const point =
        hoveredIndex.value === null
            ? undefined
            : gpx.value?.points[hoveredIndex.value];
    return point?.time === undefined || startMs.value === undefined
        ? null
        : (point.time - startMs.value) / 1000;
});

function onMapHover(index: number | null): void {
    hoveredIndex.value = index;
}

function onChartHover(time: number | null): void {
    const points = gpx.value?.points ?? [];
    if (time === null || startMs.value === undefined || points.length === 0) {
        hoveredIndex.value = null;
        return;
    }
    const target = startMs.value + time * 1000;
    let best = 0;
    for (let index = 1; index < points.length; index++) {
        const t = points[index]?.time;
        const bestTime = points[best]?.time;
        if (
            t !== undefined &&
            (bestTime === undefined ||
                Math.abs(t - target) < Math.abs(bestTime - target))
        ) {
            best = index;
        }
    }
    hoveredIndex.value = best;
}
</script>
