<template>
    <div class="tum-viewer">
        <div
            v-if="trajectory.count === 0"
            class="text-center q-pa-xl q-px-md bg-grey-1 rounded-borders border-dashed text-grey-7"
        >
            <q-icon name="sym_o_timeline" size="4em" class="q-mb-md" />
            <div class="text-h6 q-mb-sm">No poses in this file</div>
            <div v-if="trajectory.invalidLines > 0">
                {{ plural(trajectory.invalidLines, 'line') }} could not be read
                as <code>timestamp tx ty tz qx qy qz qw</code>, the first is
                line {{ trajectory.firstInvalidLine }}.
            </div>
        </div>

        <template v-else>
            <div class="facts row bg-white rounded-borders q-mb-lg">
                <div class="facts__item col-12 col-sm-6 col-md">
                    <div class="facts__label">Poses</div>
                    <div class="facts__value">
                        {{ trajectory.count.toLocaleString('en-US') }}
                        <template v-if="summary.rate">
                            · {{ formatRate(summary.rate) }}
                        </template>
                    </div>
                    <div class="text-caption text-grey-7">
                        <template v-if="truncated">
                            in the first {{ formatSize(loadedBytes) }} of
                            {{ formatSize(size) }}
                        </template>
                        <template v-else>whole file</template>
                    </div>
                </div>

                <div class="facts__item col-12 col-sm-6 col-md">
                    <div class="facts__label">Duration</div>
                    <div class="facts__value">
                        {{ formatLength(summary.duration) }}
                    </div>
                    <div class="text-caption text-grey-7">
                        <template v-if="startDate">
                            {{ clock(0) }} – {{ clock(summary.duration) }}
                        </template>
                        <template v-else>
                            t {{ formatNumber(firstTimestamp) }} –
                            {{
                                formatNumber(firstTimestamp + summary.duration)
                            }}
                            s
                        </template>
                    </div>
                </div>

                <div class="facts__item col-12 col-sm-6 col-md">
                    <div class="facts__label">Path length</div>
                    <div class="facts__value">
                        {{ formatDistance(summary.pathLength) }}
                    </div>
                    <div class="text-caption text-grey-7">
                        <template v-if="summary.meanSpeed !== undefined">
                            mean {{ formatSpeed(summary.meanSpeed) }} · peak
                            {{ formatSpeed(summary.peakSpeed ?? 0) }}
                        </template>
                        <template v-else>single pose</template>
                    </div>
                </div>

                <div class="facts__item col-12 col-sm-6 col-md">
                    <div class="facts__label">Extent</div>
                    <div class="facts__value">{{ extentLabel }} m</div>
                    <div class="text-caption text-grey-7">x × y × z</div>
                </div>

                <div class="facts__item col-12 col-sm-6 col-md">
                    <div class="facts__label">Checks</div>
                    <div
                        class="facts__value"
                        :class="{ 'text-warning-dark': issues.length > 0 }"
                    >
                        <template v-if="issues.length > 0">
                            <q-icon name="sym_o_warning" size="18px" />
                            {{ issues[0] }}
                        </template>
                        <template v-else>No issues</template>
                        <q-tooltip max-width="320px">
                            A gap is a step between timestamps
                            {{ TUM_GAP_FACTOR }} times longer than the usual
                            one. Timestamps should increase from pose to pose
                            and quaternions be of unit length.
                        </q-tooltip>
                    </div>
                    <div class="text-caption text-grey-7 ellipsis">
                        {{ checksDetail }}
                    </div>
                </div>
            </div>

            <div class="row q-col-gutter-md">
                <div class="col-12 col-md-7">
                    <div class="bg-white rounded-borders border-color q-pa-md">
                        <TrajectoryPlot
                            :trajectory="trajectory"
                            :speeds="speeds"
                            :highlight-index="highlightIndex"
                            @hover="onPlotHover"
                        />
                    </div>
                </div>
                <div class="col-12 col-md-5 column q-gutter-y-md">
                    <div class="bg-white rounded-borders border-color q-pa-md">
                        <SimpleTimeChart
                            title="Position (m)"
                            :series="positionSeries"
                            :height="120"
                            :start-time="startTimeNs"
                            :highlight-time="highlightTime"
                            @hover="onChartHover"
                        />
                    </div>
                    <div class="bg-white rounded-borders border-color q-pa-md">
                        <SimpleTimeChart
                            title="Speed (m/s)"
                            :series="speedSeries"
                            :height="100"
                            :start-time="startTimeNs"
                            :highlight-time="highlightTime"
                            @hover="onChartHover"
                        />
                    </div>
                    <div class="bg-white rounded-borders border-color q-pa-md">
                        <SimpleTimeChart
                            title="Yaw (°, continuous)"
                            :series="yawSeries"
                            :height="100"
                            :start-time="startTimeNs"
                            :highlight-time="highlightTime"
                            @hover="onChartHover"
                        />
                    </div>
                </div>
            </div>
        </template>
    </div>
</template>

<script setup lang="ts">
import type { TumTrajectory } from '@kleinkram/shared';
import {
    quaternionYaw,
    summarizeTumTrajectory,
    TUM_GAP_FACTOR,
    tumSpeeds,
    tumTimestampToDate,
} from '@kleinkram/shared';
import { formatDuration } from 'src/services/date-formating';
import { formatSize } from 'src/services/general-formatting';
import { computed, ref } from 'vue';
import SimpleTimeChart from './simple-time-chart.vue';
import TrajectoryPlot from './trajectory-plot.vue';

const properties = defineProps<{
    trajectory: TumTrajectory;
    /** Whether only the start of the file was loaded */
    truncated: boolean;
    loadedBytes: number;
    size: number;
}>();

/** A series of `SimpleTimeChart`, time relative to the first pose */
interface Series {
    name: string;
    color: string;
    data: { time: number; value: number }[];
}

/** Points per chart series; the charts subsample anything longer anyway */
const MAX_CHART_POINTS = 4000;

const summary = computed(() => summarizeTumTrajectory(properties.trajectory));
const speeds = computed(() => tumSpeeds(properties.trajectory));

const firstTimestamp = computed(() => properties.trajectory.timestamps[0] ?? 0);
const startDate = computed(() => tumTimestampToDate(firstTimestamp.value));
const startTimeNs = computed(() =>
    startDate.value
        ? BigInt(Math.round(firstTimestamp.value * 1000)) * 1_000_000n
        : undefined,
);

const extent = computed(() => {
    const { min, max } = summary.value;
    return [max.x - min.x, max.y - min.y, max.z - min.z];
});

const issues = computed(() => {
    const { gaps, unorderedSteps, nonUnitQuaternions } = summary.value;
    const list: string[] = [];
    if (properties.trajectory.invalidLines > 0)
        list.push(
            `${plural(properties.trajectory.invalidLines, 'invalid line')} (first: ${String(properties.trajectory.firstInvalidLine)})`,
        );
    if (unorderedSteps > 0)
        list.push(`${plural(unorderedSteps, 'timestamp')} out of order`);
    if (nonUnitQuaternions > 0)
        list.push(plural(nonUnitQuaternions, 'non-unit quaternion'));
    if (gaps > 0) list.push(plural(gaps, 'gap'));
    return list;
});

const checksDetail = computed(() => {
    if (issues.value.length === 0) return 'ordered, unit quaternions';
    const { gaps, longestGap } = summary.value;
    const rest = issues.value.slice(1);
    if (gaps > 0) rest.push(`longest ${longestGap.toFixed(2)} s`);
    return rest.join(' · ');
});

/** Every n-th pose, so that no series grows past `MAX_CHART_POINTS` */
const chartStride = computed(() =>
    Math.max(1, Math.ceil(properties.trajectory.count / MAX_CHART_POINTS)),
);

/**
 * Pose indices by increasing timestamp. The charts and the search from a time
 * to a pose need sorted times, which a file with unordered timestamps does
 * not have in file order.
 */
const timeOrder = computed((): ArrayLike<number> => {
    const { timestamps, count } = properties.trajectory;
    const order = Uint32Array.from({ length: count }, (_, index) => index);
    if (summary.value.unorderedSteps === 0) return order;
    // a typed array sorts in place with the comparator; `toSorted` is not in
    // the library the frontend targets
    // eslint-disable-next-line unicorn/no-array-sort
    return order.sort(
        (a, b) => (timestamps[a] ?? 0) - (timestamps[b] ?? 0) || a - b,
    );
});

function series(
    name: string,
    color: string,
    values: ArrayLike<number>,
): Series {
    const { timestamps, count } = properties.trajectory;
    const order = timeOrder.value;
    const start = firstTimestamp.value;
    const data: Series['data'] = [];
    const push = (position: number): void => {
        const index = order[position] ?? 0;
        data.push({
            time: (timestamps[index] ?? 0) - start,
            value: values[index] ?? 0,
        });
    };
    for (let position = 0; position < count; position += chartStride.value) {
        push(position);
    }
    // keep the last pose, else the charts end before the trajectory does
    if (count > 0 && (count - 1) % chartStride.value !== 0) push(count - 1);
    return { name, color, data };
}

const positionSeries = computed((): Series[] => [
    series('x', '#e53935', properties.trajectory.x),
    series('y', '#43a047', properties.trajectory.y),
    series('z', '#1e88e5', properties.trajectory.z),
]);

const speedSeries = computed((): Series[] => [
    series('speed', '#1e88e5', speeds.value),
]);

/** Yaw in degrees, unwrapped so that a turn past ±180° does not jump */
const yawSeries = computed((): Series[] => {
    const { qx, qy, qz, qw, count } = properties.trajectory;
    const yaw = new Float64Array(count);
    let offset = 0;
    let previous = 0;
    for (let index = 0; index < count; index++) {
        const raw =
            (quaternionYaw(
                qx[index] ?? 0,
                qy[index] ?? 0,
                qz[index] ?? 0,
                qw[index] ?? 0,
            ) *
                180) /
            Math.PI;
        if (index > 0) {
            if (raw - previous > 180) offset -= 360;
            else if (raw - previous < -180) offset += 360;
        }
        previous = raw;
        yaw[index] = raw + offset;
    }
    return [series('yaw', '#1e88e5', yaw)];
});

// --- linked cursor between the plot and the charts ---
const highlightIndex = ref<number | undefined>();
const highlightTime = computed(() =>
    highlightIndex.value === undefined
        ? null
        : (properties.trajectory.timestamps[highlightIndex.value] ?? 0) -
          firstTimestamp.value,
);

function onPlotHover(index: number | undefined): void {
    highlightIndex.value = index;
}

function onChartHover(time: number | null): void {
    if (time === null) {
        highlightIndex.value = undefined;
        return;
    }
    // first pose at or after the time under the cursor
    const { timestamps, count } = properties.trajectory;
    const order = timeOrder.value;
    const target = firstTimestamp.value + time;
    let low = 0;
    let high = count - 1;
    while (low < high) {
        const middle = Math.floor((low + high) / 2);
        if ((timestamps[order[middle] ?? 0] ?? 0) < target) low = middle + 1;
        else high = middle;
    }
    highlightIndex.value = order[low];
}

// --- formatting ---
const plural = (count: number, noun: string): string =>
    `${count.toLocaleString('en-US')} ${noun}${count === 1 ? '' : 's'}`;

const formatRate = (hz: number): string =>
    hz >= 10 ? `${hz.toFixed(0)} Hz` : `${hz.toFixed(1)} Hz`;

const formatDistance = (metres: number): string =>
    metres >= 1000
        ? `${(metres / 1000).toFixed(2)} km`
        : `${metres.toFixed(metres < 10 ? 2 : 1)} m`;

const formatSpeed = (speed: number): string => `${speed.toFixed(2)} m/s`;

/** The three sides with one precision, finer for a trajectory under 10 cm */
const extentLabel = computed(() => {
    const digits = Math.max(...extent.value) < 0.1 ? 3 : 2;
    return extent.value.map((side) => side.toFixed(digits)).join(' × ');
});

const formatNumber = (value: number): string => value.toFixed(2);

const formatLength = (seconds: number): string =>
    seconds < 10 ? `${seconds.toFixed(2)} s` : formatDuration(seconds);

function clock(offsetSeconds: number): string {
    const date = new Date((firstTimestamp.value + offsetSeconds) * 1000);
    return [date.getHours(), date.getMinutes(), date.getSeconds()]
        .map((part) => String(part).padStart(2, '0'))
        .join(':');
}
</script>

<style scoped>
.border-color {
    border: 1px solid #e0e0e0;
}

.border-dashed {
    border: 1px dashed #ccc;
}

.facts {
    border: 1px solid #e0e0e0;
}

.facts__item {
    padding: 12px 16px;
    min-width: 0;
    border-right: 1px solid #e0e0e0;
}

.facts__item:last-child {
    border-right: 0;
}

.facts__label {
    font-size: 12px;
    color: #666;
}

.facts__value {
    font-size: 14.5px;
    font-weight: 500;
}

.text-warning-dark {
    color: #b45309;
}

@media (max-width: 1023px) {
    .facts__item {
        border-right: 0;
        border-bottom: 1px solid #e0e0e0;
    }

    .facts__item:last-child {
        border-bottom: 0;
    }
}
</style>
