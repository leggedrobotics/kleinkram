<template>
    <div :class="$q.screen.xs ? 'q-py-md' : 'q-pa-md'">
        <p class="help-text q-mb-lg" style="max-width: 650px">
            While an action runs we sample the CPU and memory usage of its
            container about once per second. Those samples are compared against
            the limits configured on the action template.
        </p>

        <!--
            An action whose container produced no stats event at all is stored
            with an empty sample list and zeroed aggregates. Those zeros are
            "not measured", not "measured as zero", so the whole read-out is
            replaced by an empty state rather than showing them as figures.
        -->
        <template v-if="hasSamples">
            <div class="row q-col-gutter-md">
                <div
                    v-for="stat in stats"
                    :key="stat.label"
                    class="col-12 col-md-4"
                >
                    <div class="metric-tile">
                        <div class="metric-tile__header">
                            <q-icon
                                :name="stat.icon"
                                size="18px"
                                class="text-icon-secondary"
                            />
                            <span class="metric-tile__label">{{
                                stat.label
                            }}</span>
                            <q-icon
                                name="sym_o_help"
                                size="16px"
                                class="metric-tile__help"
                            >
                                <q-tooltip>{{ stat.hint }}</q-tooltip>
                            </q-icon>
                        </div>

                        <div class="metric-tile__value">
                            <span class="metric-tile__number">{{
                                stat.value
                            }}</span>
                            <span class="metric-tile__unit">{{
                                stat.unit
                            }}</span>
                            <span class="metric-tile__limit"
                                >of {{ stat.limit }}</span
                            >
                        </div>

                        <div
                            class="metric-tile__meter"
                            role="progressbar"
                            :aria-label="stat.label"
                            :aria-valuenow="
                                Math.round(Math.min(stat.ratio, 1) * 100)
                            "
                            :aria-valuetext="`${formatPercent(stat.ratio * 100)} of limit`"
                            aria-valuemin="0"
                            aria-valuemax="100"
                        >
                            <div
                                class="metric-tile__meter-fill"
                                :style="{
                                    width: `${Math.min(stat.ratio, 1) * 100}%`,
                                    backgroundColor: statusColor(stat.ratio),
                                }"
                            />
                        </div>

                        <div
                            class="metric-tile__status"
                            :style="{ color: statusTextColor(stat.ratio) }"
                        >
                            <span
                                class="metric-tile__dot"
                                :style="{
                                    backgroundColor: statusColor(stat.ratio),
                                }"
                            />
                            {{ formatPercent(stat.ratio * 100) }} of limit ·
                            {{ statusLabel(stat.ratio) }}
                        </div>
                    </div>
                </div>
            </div>

            <div class="section-heading">
                <h2 class="text-h5 q-ma-none text-grey-9">Usage over time</h2>
                <span class="help-text">
                    {{ samples.length }} samples over
                    {{ formatDuration(duration) }}
                </span>
            </div>

            <div class="row q-col-gutter-md">
                <div
                    v-for="chart in charts"
                    :key="chart.title"
                    class="col-12 col-md-6"
                >
                    <div class="chart-panel">
                        <div class="chart-panel__header">
                            <span
                                class="chart-panel__swatch"
                                :style="{ backgroundColor: chart.color }"
                            />
                            <span class="chart-panel__title">{{
                                chart.title
                            }}</span>
                            <span class="chart-panel__meta">{{
                                chart.meta
                            }}</span>
                        </div>
                        <v-chart
                            class="chart"
                            :option="chart.option"
                            :aria-label="chart.title"
                            autoresize
                        />
                    </div>
                </div>
            </div>
        </template>

        <div v-else class="chart-panel chart-panel--empty">
            <q-icon
                name="sym_o_monitoring"
                size="32px"
                class="text-icon-secondary q-mb-sm"
            />
            <div class="text-body2">No samples were recorded</div>
            <div class="help-text q-mt-xs" style="max-width: 420px">
                The action finished before the first sample was taken, so there
                are no figures to show for this run.
            </div>
        </div>
    </div>
</template>

<script setup lang="ts">
import { ActionDto } from '@kleinkram/api-dto';
import { ResourceUsage } from '@kleinkram/shared';
// @ts-ignore
import { LineChart } from 'echarts/charts';
import {
    GridComponent,
    MarkLineComponent,
    TooltipComponent,
} from 'echarts/components';
import { use } from 'echarts/core';
import { CanvasRenderer } from 'echarts/renderers';
import { format } from 'quasar';
import { computed } from 'vue';
import VChart from 'vue-echarts';

interface TooltipParameter {
    marker: string;
    seriesName: string;
    value: [number, number];
}

const { humanStorageSize } = format;

use([
    CanvasRenderer,
    LineChart,
    GridComponent,
    TooltipComponent,
    MarkLineComponent,
]);

// Design tokens (see src/css/quasar.variables.sass). ECharts needs literal
// colors, so the ones used inside chart options are repeated here.
const BORDER_SUBTLE = '#e0e0e0';
const TEXT_SECONDARY = '#525252';
const TEXT_PRIMARY = '#161616';
const SUPPORT_SUCCESS = '#24a148';
const SUPPORT_WARNING = '#f1c21b';
const SUPPORT_ERROR = '#da1e28';
// Same two series colors as the storage chart on the dashboard.
const MEMORY_COLOR = '#0f62fe';
const CPU_COLOR = '#8a3ffc';

const props = defineProps<{
    action: ActionDto;
}>();

const resourceUsage = computed<ResourceUsage | undefined>(
    () => props.action.resourceUsage,
);

const samples = computed(() => resourceUsage.value?.samples ?? []);
const hasSamples = computed(() => samples.value.length > 0);
const duration = computed(() => samples.value.at(-1)?.t ?? 0);

const memoryLimitBytes = computed(
    () => (props.action.template.cpuMemory || 2) * 1024 * 1024 * 1024,
);

const cpuCoresLimit = computed(() => props.action.template.cpuCores || 1);
const cpuLimitPercent = computed(() => cpuCoresLimit.value * 100);

/**
 * `humanStorageSize` returns value and unit in one string ("3.2GB"); the tiles
 * render them at different sizes, so they are split apart here.
 */
const splitStorageSize = (bytes: number): [string, string] => {
    const formatted = humanStorageSize(bytes);
    const match = /^([\d.]+)\s*(\D+)$/.exec(formatted);
    return match?.[1] && match[2] ? [match[1], match[2]] : [formatted, ''];
};

const formatPercent = (percent: number) => `${percent.toFixed(1)}%`;

const formatDuration = (seconds: number) => {
    const minutes = Math.floor(seconds / 60);
    const rest = Math.floor(seconds % 60);
    return minutes > 0
        ? `${String(minutes)}:${String(rest).padStart(2, '0')} min`
        : `${String(rest)}s`;
};

const formatCores = (percent: number) => (percent / 100).toFixed(2);

const ratio = (value: number, limit: number) => (limit > 0 ? value / limit : 0);

const statusColor = (value: number) => {
    if (value >= 1) return SUPPORT_ERROR;
    if (value >= 0.8) return SUPPORT_WARNING;
    return SUPPORT_SUCCESS;
};

// Amber on white is too faint to read, so only the critical state colors the
// text; the dot and the meter carry the status everywhere else.
const statusTextColor = (value: number) =>
    value >= 1 ? SUPPORT_ERROR : TEXT_SECONDARY;

const statusLabel = (value: number) => {
    if (value >= 1) return 'at the limit';
    if (value >= 0.8) return 'close to the limit';
    return 'within the limit';
};

const stats = computed(() => {
    const usage = resourceUsage.value;
    const [maxMemoryValue, maxMemoryUnit] = splitStorageSize(
        usage?.maxMemoryBytes ?? 0,
    );
    const [limitValue, limitUnit] = splitStorageSize(memoryLimitBytes.value);
    const cores = `${String(cpuCoresLimit.value)} core${cpuCoresLimit.value > 1 ? 's' : ''}`;

    return [
        {
            label: 'Maximum memory',
            icon: 'sym_o_memory',
            value: maxMemoryValue,
            unit: maxMemoryUnit,
            limit: `${limitValue} ${limitUnit}`,
            ratio: ratio(usage?.maxMemoryBytes ?? 0, memoryLimitBytes.value),
            hint: 'Highest memory usage measured in the action container. Exceeding the limit terminates the container.',
        },
        {
            label: 'Average CPU',
            icon: 'sym_o_speed',
            value: formatCores(usage?.avgCpuPercent ?? 0),
            unit: 'cores',
            limit: cores,
            ratio: ratio(usage?.avgCpuPercent ?? 0, cpuLimitPercent.value),
            hint: 'Mean CPU usage across all samples in which the container used the CPU. A low value means the action is not using the cores it reserved.',
        },
        {
            label: 'Maximum CPU',
            icon: 'sym_o_bolt',
            value: formatCores(usage?.maxCpuPercent ?? 0),
            unit: 'cores',
            limit: cores,
            ratio: ratio(usage?.maxCpuPercent ?? 0, cpuLimitPercent.value),
            hint: 'Highest CPU usage measured in the action container, summed over all cores.',
        },
    ];
});

// Samples are drawn as dots only while they are few enough to tell apart.
const MAX_SAMPLES_WITH_DOTS = 60;

const STORAGE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];

/** Bytes in the unit `humanStorageSize` picks for this value. */
const bytesPerStorageUnit = (bytes: number) =>
    1024 **
    Math.min(
        Math.max(0, Math.floor(Math.log(bytes) / Math.log(1024))),
        STORAGE_UNITS.length - 1,
    );

/** The fewest decimals that write `step` exactly, e.g. 2 for 0.25, 1 for 12.5. */
const decimalsOf = (step: number) => {
    for (let decimals = 0; decimals < 6; decimals++) {
        if (Math.abs(Number(step.toFixed(decimals)) - step) <= step * 1e-6) {
            return decimals;
        }
    }
    return 6;
};

/**
 * An axis label with as many decimals as the gridline step needs, so that
 * neither a fitted axis over very low usage nor a step like 12.5 GB loses
 * the digits that tell the gridlines apart.
 */
const axisLabel = (value: number, step: number) =>
    String(Number(value.toFixed(decimalsOf(step))));

/** 1, 2, 2.5 or 5 times a power of ten, at least `value`. */
const niceStep = (value: number) => {
    const magnitude = 10 ** Math.floor(Math.log10(value));
    const step = [1, 2, 2.5, 5, 10].find(
        (factor) => factor * magnitude >= value,
    );
    return (step ?? 10) * magnitude;
};

interface AxisScale {
    max: number;
    step: number;
    limitOnScale: boolean;
}

/**
 * While the usage comes within half of the limit, the axis runs up to the
 * limit and the limit is drawn as a line, with gridlines at its quarters.
 * Lower usage gets an axis fitted to the data, so that a run using a tenth
 * of its memory does not show up as a flat line; the tiles above still say
 * how far it is from the limit.
 */
const axisScale = (
    data: [number, number][],
    limit: number,
    unitOf: (value: number) => number,
): AxisScale => {
    const dataMax = Math.max(0, ...data.map(([, value]) => value));
    if (dataMax === 0 || dataMax >= limit / 2) {
        const step = limit / 4;
        return {
            max: Math.max(limit, Math.ceil(dataMax / step) * step),
            step,
            limitOnScale: true,
        };
    }
    // Rounded in the unit the axis is labeled in, not in raw values.
    const unit = unitOf(dataMax * 1.1);
    const step = niceStep((dataMax * 1.1) / 4 / unit) * unit;
    return {
        max: Math.ceil((dataMax * 1.1) / step) * step,
        step,
        limitOnScale: false,
    };
};

const limitMeta = (label: string, scale: AxisScale) =>
    scale.limitOnScale ? `limit ${label}` : `limit ${label}, off scale`;

const baseChartOption = (
    color: string,
    name: string,
    data: [number, number][],
    scale: AxisScale,
    limit: number,
    limitLabel: string,
    formatValue: (value: number) => string,
    axisUnit: string,
    formatAxisValue: (value: number) => string,
) => ({
    // Samples arrive every few seconds while the action runs; the chart
    // shows each update as it is instead of tweening to it.
    animation: false,
    grid: { top: 16, left: 4, right: 12, bottom: 4, containLabel: true },
    tooltip: {
        trigger: 'axis',
        backgroundColor: '#ffffff',
        borderColor: BORDER_SUBTLE,
        borderWidth: 1,
        padding: [6, 10],
        textStyle: { color: TEXT_PRIMARY, fontSize: 12 },
        extraCssText: 'border-radius: 4px; box-shadow: 0 2px 6px #16161614;',
        axisPointer: {
            type: 'line',
            lineStyle: { color: '#8d8d8d', type: 'dashed' },
        },
        formatter: (parameters: unknown) => {
            const list = (
                Array.isArray(parameters) ? parameters : [parameters]
            ) as TooltipParameter[];
            const point = list[0];
            if (!point) return '';
            return `${formatDuration(point.value[0])}<br/>${point.marker} ${
                point.seriesName
            }: ${formatValue(point.value[1])}`;
        },
    },
    xAxis: {
        type: 'value',
        min: 0,
        max: Math.max(duration.value, 1),
        axisLine: { lineStyle: { color: BORDER_SUBTLE } },
        axisTick: { show: false },
        splitLine: { show: false },
        axisLabel: {
            color: TEXT_SECONDARY,
            fontSize: 11,
            formatter: (value: number) => formatDuration(value),
        },
    },
    yAxis: {
        type: 'value',
        min: 0,
        max: scale.max,
        interval: scale.step,
        name: axisUnit,
        nameTextStyle: {
            color: TEXT_SECONDARY,
            fontSize: 11,
            align: 'left',
        },
        nameGap: 8,
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { lineStyle: { color: BORDER_SUBTLE } },
        axisLabel: {
            color: TEXT_SECONDARY,
            fontSize: 11,
            formatter: (value: number) => formatAxisValue(value),
        },
    },
    series: [
        {
            name,
            type: 'line',
            data,
            // Straight segments between the measured samples: a smoothed
            // curve would draw values between them that were never measured.
            smooth: false,
            showSymbol: data.length <= MAX_SAMPLES_WITH_DOTS,
            symbol: 'emptyCircle',
            symbolSize: 5,
            lineStyle: { width: 1.5, color },
            itemStyle: { color },
            areaStyle: { color, opacity: 0.08 },
            markLine: scale.limitOnScale
                ? {
                      silent: true,
                      symbol: 'none',
                      lineStyle: {
                          color: '#8d8d8d',
                          type: 'dashed',
                          width: 1,
                      },
                      label: {
                          formatter: limitLabel,
                          color: TEXT_SECONDARY,
                          fontSize: 11,
                          position: 'insideEndTop',
                          // The label sits on top of the curve, so it needs
                          // a background to stay readable.
                          backgroundColor: '#ffffff',
                          padding: [2, 4],
                      },
                      data: [{ yAxis: limit }],
                  }
                : undefined,
        },
    ],
});

const charts = computed(() => {
    const [memoryLimitValue, memoryLimitUnit] = splitStorageSize(
        memoryLimitBytes.value,
    );
    const [peakValue, peakUnit] = splitStorageSize(
        resourceUsage.value?.maxMemoryBytes ?? 0,
    );
    const cores = `${String(cpuCoresLimit.value)} core${cpuCoresLimit.value > 1 ? 's' : ''}`;

    const memoryData = samples.value.map((s): [number, number] => [s.t, s.m]);
    const memoryScale = axisScale(
        memoryData,
        memoryLimitBytes.value,
        bytesPerStorageUnit,
    );
    // Every gridline shares the unit of the axis maximum, so only the
    // number has to be drawn on the axis.
    const [, memoryAxisUnit] = splitStorageSize(memoryScale.max);
    const memoryUnitBytes = bytesPerStorageUnit(memoryScale.max);

    const cpuData = samples.value.map((s): [number, number] => [s.t, s.c]);
    const cpuScale = axisScale(cpuData, cpuLimitPercent.value, () => 100);

    return [
        {
            title: 'Memory',
            color: MEMORY_COLOR,
            meta: `peak ${peakValue} ${peakUnit} · ${limitMeta(`${memoryLimitValue} ${memoryLimitUnit}`, memoryScale)}`,
            option: baseChartOption(
                MEMORY_COLOR,
                'Memory',
                memoryData,
                memoryScale,
                memoryLimitBytes.value,
                `Limit ${memoryLimitValue} ${memoryLimitUnit}`,
                (value: number) => humanStorageSize(value),
                memoryAxisUnit,
                (value: number) =>
                    axisLabel(
                        value / memoryUnitBytes,
                        memoryScale.step / memoryUnitBytes,
                    ),
            ),
        },
        {
            title: 'CPU',
            color: CPU_COLOR,
            meta: `peak ${formatCores(resourceUsage.value?.maxCpuPercent ?? 0)} · ${limitMeta(cores, cpuScale)}`,
            option: baseChartOption(
                CPU_COLOR,
                'CPU',
                cpuData,
                cpuScale,
                cpuLimitPercent.value,
                `Limit ${cores}`,
                (value: number) => `${formatCores(value)} cores`,
                'cores',
                (value: number) => axisLabel(value / 100, cpuScale.step / 100),
            ),
        },
    ];
});
</script>

<style scoped>
/*
 * The app renders surfaces flat and bordered (tables, log output, inputs), so
 * the tiles and chart panels use the same 1px $border-subtle-00 frame instead
 * of Quasar's elevated cards.
 */
.section-heading {
    display: flex;
    align-items: baseline;
    flex-wrap: wrap;
    gap: 12px;
    margin: 40px 0 8px;
}

.metric-tile,
.chart-panel {
    background-color: #ffffff;
    border: 1px solid #e0e0e0;
    border-radius: 4px;
}

.metric-tile {
    height: 100%;
    padding: 16px;
}

.metric-tile__header {
    display: flex;
    align-items: center;
    gap: 6px;
}

.metric-tile__label {
    color: #525252;
    font-size: 12px;
    line-height: 16px;
}

.metric-tile__help {
    color: #a8a8a8;
    cursor: help;
}

.metric-tile__value {
    display: flex;
    align-items: baseline;
    flex-wrap: wrap;
    gap: 4px;
    margin-top: 12px;
}

.metric-tile__number {
    color: #161616;
    font-size: 32px;
    line-height: 36px;
    font-weight: 400;
}

.metric-tile__unit {
    color: #161616;
    font-size: 16px;
}

.metric-tile__limit {
    color: #525252;
    font-size: 12px;
    margin-left: 4px;
}

.metric-tile__meter {
    margin-top: 12px;
    height: 4px;
    border-radius: 2px;
    background-color: #e0e0e0;
    overflow: hidden;
}

.metric-tile__meter-fill {
    height: 100%;
    transition: width 0.3s ease;
}

.metric-tile__status {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-top: 8px;
    font-size: 12px;
    line-height: 16px;
}

.metric-tile__dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    flex: 0 0 auto;
}

.chart-panel {
    padding: 16px;
}

.chart-panel__header {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
}

.chart-panel__swatch {
    width: 8px;
    height: 8px;
    border-radius: 2px;
}

.chart-panel__title {
    color: #161616;
    font-size: 14px;
    font-weight: 500;
}

.chart-panel__meta {
    color: #525252;
    font-size: 12px;
}

.chart-panel--empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    padding: 48px 16px;
    color: #525252;
}

.chart {
    height: 260px;
    width: 100%;
    margin-top: 8px;
}

/* Charts are unreadable when they keep their desktop height on a phone */
@media (max-width: 599px) {
    .chart {
        height: 200px;
    }
}
</style>
