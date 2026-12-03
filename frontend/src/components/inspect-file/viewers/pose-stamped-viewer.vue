<template>
    <div class="pose-stamped-viewer">
        <ViewerLayout
            :messages="messages"
            :total-count="totalCount"
            :is-loading="isLoading"
        >
            <template #header-extra>
                <q-badge outline color="grey-7"> Frame: {{ frameId }} </q-badge>
            </template>

            <div v-if="isLoading" class="row q-col-gutter-md">
                <div class="col-12">
                    <SkeletonTimeChart
                        title="Position (m)"
                        :current="messages.length"
                        :total="totalCount"
                    />
                </div>
            </div>

            <div v-else class="row q-col-gutter-md">
                <!-- Position -->
                <div class="col-12">
                    <SimpleTimeChart
                        title="Position (m)"
                        :series="positionSeries"
                        y-axis-label="m"
                        :height="200"
                        :start-time="startTime"
                    />
                </div>
            </div>
        </ViewerLayout>
    </div>
</template>

<script setup lang="ts">
import { debounce } from 'quasar';
import { computed, markRaw, onMounted, shallowRef, watch } from 'vue';
import ViewerLayout from './common/viewer-layout.vue';
import SimpleTimeChart, { ChartSeries } from './simple-time-chart.vue';
import SkeletonTimeChart from './skeleton-time-chart.vue';

const properties = defineProps<{
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    messages: any[];
    totalCount: number;
    topicName: string;
}>();

const emit = defineEmits(['load-required']);

onMounted(() => {
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    if (!properties.messages || properties.messages.length === 0)
        emit('load-required');
});

// Render as soon as there is something to draw, then keep filling in.
// Waiting for the last message means watching a skeleton while the data is
// already on screen-worthy scale: the loaded count in the header shows
// progress, so there is nothing to gain by withholding the plot.
const MIN_RENDERABLE_MESSAGES = 2;

// Capped at what the topic actually holds: a topic of a single message would
// otherwise never reach the floor, and sit on its skeleton after loading has
// finished.
const isLoading = computed(
    () =>
        properties.messages.length <
        Math.min(MIN_RENDERABLE_MESSAGES, properties.totalCount),
);

const startTime = computed(() => {
    if (properties.messages.length === 0) return;
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return
    return properties.messages[0].logTime;
});

const frameId = computed(
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return
    () => properties.messages[0]?.data?.header?.frame_id ?? '-',
);

const positionSeries = shallowRef<ChartSeries[]>([]);

const updateCharts = debounce(() => {
    if (properties.messages.length === 0) {
        positionSeries.value = [];
        return;
    }

    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
    const logStartTime = properties.messages[0].logTime;

    // eslint-disable-next-line @typescript-eslint/naming-convention
    const length_ = properties.messages.length;

    const t = new Float32Array(length_);
    const px = new Float32Array(length_);
    const py = new Float32Array(length_);
    const pz = new Float32Array(length_);

    for (let index = 0; index < length_; index++) {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        const message = properties.messages[index];
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        const logTime = message.logTime as bigint;
        t[index] = Number(logTime - (logStartTime as bigint)) / 1_000_000_000;

        // PoseWithCovarianceStamped nests the pose one level deeper
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
        const pose = message.data.pose?.pose ?? message.data.pose;
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
        const pos = pose?.position ?? {};
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
        px[index] = pos.x ?? 0;
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
        py[index] = pos.y ?? 0;
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
        pz[index] = pos.z ?? 0;
    }

    const makeData = (values: Float32Array) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const result: any[] = Array.from({ length: length_ });
        for (let index = 0; index < length_; index++) {
            result[index] = { time: t[index], value: values[index] };
        }
        // eslint-disable-next-line @typescript-eslint/no-unsafe-return
        return result;
    };

    positionSeries.value = markRaw([
        { name: 'X', color: '#F44336', data: makeData(px) },
        { name: 'Y', color: '#4CAF50', data: makeData(py) },
        { name: 'Z', color: '#2196F3', data: makeData(pz) },
    ]);
}, 500);

watch(() => properties.messages.length, updateCharts, { immediate: true });
</script>

<style scoped>
/* No styles needed */
</style>
