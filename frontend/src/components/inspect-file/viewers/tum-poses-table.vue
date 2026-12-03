<template>
    <div class="tum-poses-table">
        <div class="text-caption text-grey-7 q-mb-sm">
            <template v-if="startDate">
                t relative to the first pose,
                {{ formatDate(startDate, true) }}
            </template>
            <template v-else>t relative to the first pose</template>
            <template v-if="truncated">
                · first {{ trajectory.count.toLocaleString('en-US') }} poses,
                the preview reads the first {{ formatSize(loadedBytes) }} of the
                file
            </template>
        </div>
        <q-virtual-scroll
            type="table"
            :items="indices"
            :virtual-scroll-item-size="29"
            :virtual-scroll-sticky-size-start="30"
            class="poses-scroll bg-white rounded-borders"
        >
            <template #before>
                <thead>
                    <tr>
                        <th v-for="column in COLUMNS" :key="column">
                            {{ column }}
                        </th>
                    </tr>
                </thead>
            </template>
            <template #default="{ item }">
                <tr :key="item">
                    <td class="text-grey-7">{{ item + 1 }}</td>
                    <td>{{ relative(item) }}</td>
                    <td>{{ trajectory.timestamps[item]?.toFixed(6) }}</td>
                    <td v-for="key in VALUES" :key="key">
                        {{ trajectory[key][item]?.toFixed(4) }}
                    </td>
                </tr>
            </template>
        </q-virtual-scroll>
    </div>
</template>

<script setup lang="ts">
import type { TumTrajectory } from '@kleinkram/shared';
import { tumTimestampToDate } from '@kleinkram/shared';
import { formatDate } from 'src/services/date-formating';
import { formatSize } from 'src/services/general-formatting';
import { computed } from 'vue';

const properties = defineProps<{
    trajectory: TumTrajectory;
    truncated: boolean;
    loadedBytes: number;
}>();

const COLUMNS = [
    '#',
    't (s)',
    'timestamp',
    'x',
    'y',
    'z',
    'qx',
    'qy',
    'qz',
    'qw',
];
const VALUES = ['x', 'y', 'z', 'qx', 'qy', 'qz', 'qw'] as const;

// rows are drawn from the columns of the trajectory, the table only holds
// their numbers
const indices = computed(() =>
    Array.from({ length: properties.trajectory.count }, (_, index) => index),
);

const first = computed(() => properties.trajectory.timestamps[0] ?? 0);
const startDate = computed(() => tumTimestampToDate(first.value));

const relative = (index: number): string =>
    ((properties.trajectory.timestamps[index] ?? 0) - first.value).toFixed(3);
</script>

<style scoped>
.poses-scroll {
    max-height: 70vh;
    border: 1px solid #e0e0e0;
    font-variant-numeric: tabular-nums;
    font-size: 12.5px;
}

.poses-scroll :deep(table) {
    width: 100%;
    border-collapse: collapse;
}

.poses-scroll th,
.poses-scroll td {
    padding: 5px 12px;
    text-align: right;
    white-space: nowrap;
    border-bottom: 1px solid #eee;
    height: 29px;
}

.poses-scroll thead th {
    position: sticky;
    top: 0;
    z-index: 1;
    background: #fafafa;
    font-weight: 500;
    color: #666;
}
</style>
