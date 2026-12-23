<template>
    <div class="log-facts row bg-white rounded-borders q-mb-lg">
        <div
            v-for="fact in facts"
            :key="fact.label"
            class="log-facts__item col-12 col-sm-6 col-md"
        >
            <div class="text-placeholder">{{ fact.label }}</div>
            <div
                class="log-facts__value ellipsis"
                :class="{ 'text-negative': fact.alert }"
            >
                {{ fact.value }}
            </div>
            <div class="text-caption text-grey-7 ellipsis">
                {{ fact.caption }}
            </div>
        </div>
    </div>
</template>

<script setup lang="ts">
import type { TopicDto } from '@kleinkram/api-dto/types/topic.dto';
import {
    SBP_EPHEMERIS_TYPES,
    SBP_MSG_OBS,
    sbpMessageName,
} from '@kleinkram/shared';
import { formatSize } from 'src/services/general-formatting';
import type { NovatelSummary } from 'src/services/log-preview';
import type { SbpSummary } from 'src/services/sbp-preview';
import { sbpFixModeName } from 'src/services/sbp-preview';
import { computed } from 'vue';
import type { GeoPoint } from './common/geo';
import { trackLengthMeters } from './common/geo';

const properties = defineProps<{
    format: 'novatel' | 'text' | 'sbp';
    /** Topics as stored, or derived from the summary for an unindexed log. */
    topics: Pick<TopicDto, 'name' | 'nrMessages' | 'firstSeen' | 'lastSeen'>[];
    /** Whether the topics count the whole file. */
    indexed: boolean;
    /** NovAtel only: what the browser read from the file itself. */
    summary?: NovatelSummary | undefined;
    /** SBP only: what the browser read from the file itself. */
    sbpSummary?: SbpSummary | undefined;
    summaryFailed?: boolean;
}>();

interface Fact {
    label: string;
    value: string;
    caption: string;
    alert?: boolean;
}

const countOf = (topic: { nrMessages?: bigint | number | undefined }): number =>
    Number(topic.nrMessages ?? 0);

const total = computed(() =>
    properties.topics.reduce((sum, topic) => sum + countOf(topic), 0),
);

const formatCount = (value: number): string => value.toLocaleString('de-CH');

const pad = (value: number): string => String(value).padStart(2, '0');
const clock = (time: Date | string): string => {
    const date = new Date(time);
    return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
};

const plural = (count: number, word: string): string =>
    `${formatCount(count)} ${word}${count === 1 ? '' : 's'}`;

const pending = (): string =>
    properties.summaryFailed ? 'Not readable' : 'Reading…';

const formatDistance = (meters: number): string =>
    meters >= 1000
        ? `${(meters / 1000).toFixed(2)} km`
        : `${meters.toFixed(0)} m`;

const receiverFact = (summary: NovatelSummary | undefined): Fact => {
    if (!summary) return { label: 'Receiver', value: pending(), caption: '' };
    const receiver = summary.receiver;
    return {
        label: 'Receiver',
        value: `NovAtel ${receiver?.hardware.split('-')[0] ?? 'OEM7'}`,
        caption: receiver
            ? `${receiver.firmware} · S/N ${receiver.serial}`
            : 'No VERSION log',
    };
};

const solutionFact = (summary: NovatelSummary | undefined): Fact => {
    const latest = summary?.latest;
    const sigma = latest?.horizontalSigma;
    const sigmaText =
        sigma === undefined || !Number.isFinite(sigma)
            ? undefined
            : `σ ${sigma.toFixed(sigma < 1 ? 2 : 1)} m`;
    return {
        label: 'Solution',
        value: latest?.positionType ?? (summary ? 'No fix' : pending()),
        caption: [latest?.insStatus, sigmaText].filter(Boolean).join(' · '),
    };
};

const trackFact = (
    summary:
        { track: GeoPoint[]; trackSource?: string | undefined } | undefined,
): Fact => {
    if (!summary) return { label: 'Track', value: pending(), caption: '' };
    return {
        label: 'Track',
        value:
            summary.track.length > 0
                ? formatDistance(trackLengthMeters(summary.track))
                : 'No position',
        caption: summary.trackSource ?? '',
    };
};

const novatelFacts = computed<Fact[]>(() => {
    const summary = properties.summary;
    return [
        receiverFact(summary),
        solutionFact(summary),
        {
            label: 'Messages',
            value: `${formatCount(total.value)} · ${plural(properties.topics.length, 'type')}`,
            caption:
                properties.indexed || !summary
                    ? 'whole file'
                    : `in the first ${formatSize(summary.scannedBytes, 1000, 1)}, not indexed yet`,
        },
        trackFact(summary),
    ];
});

/** Earliest `firstSeen`, or latest `lastSeen`, of the named topics. */
const boundOf = (
    names: string[],
    bound: 'firstSeen' | 'lastSeen',
): Date | undefined => {
    const times = properties.topics
        .filter((topic) => names.includes(topic.name))
        .map((topic) => topic[bound])
        .filter((time) => time !== null)
        .map((time) => new Date(time).getTime());
    if (times.length === 0) return undefined;
    return new Date(
        bound === 'firstSeen' ? Math.min(...times) : Math.max(...times),
    );
};

const problemsCaption = (
    errors: number,
    firstError: Date | undefined,
): string => {
    if (firstError) return `first error at ${clock(firstError)}`;
    return errors > 0 ? 'errors without a time stamp' : 'no errors';
};

const textFacts = computed<Fact[]>(() => {
    const count = (name: string): number =>
        countOf(properties.topics.find((topic) => topic.name === name) ?? {});
    const errors = count('FATAL') + count('ERROR');
    const warnings = count('WARN');
    const firstError = boundOf(['FATAL', 'ERROR'], 'firstSeen');
    const levels = properties.topics.map((topic) => topic.name);
    const start = boundOf(levels, 'firstSeen');
    const end = boundOf(levels, 'lastSeen');
    return [
        {
            label: 'Entries',
            value: formatCount(total.value),
            caption: plural(properties.topics.length, 'level'),
        },
        {
            label: 'Problems',
            value:
                errors + warnings === 0
                    ? 'None'
                    : `${plural(errors, 'error')} · ${plural(warnings, 'warning')}`,
            caption: problemsCaption(errors, firstError),
            alert: errors > 0,
        },
        {
            label: 'Time stamps',
            value:
                start && end ? `${clock(start)} – ${clock(end)}` : 'None found',
            caption:
                start && end
                    ? 'first and last entry'
                    : 'the recording window stays unknown',
        },
    ];
});

const percent = (count: number, total: number): string =>
    `${String(Math.round((100 * count) / total))} %`;

/** Messages of one SBP type in the whole file. */
const countOfSbpType = (type: number): number =>
    countOf(
        properties.topics.find(
            (topic) => topic.name === sbpMessageName(type),
        ) ?? {},
    );

const fixModeFact = (summary: SbpSummary | undefined): Fact => {
    if (!summary) return { label: 'Solution', value: pending(), caption: '' };
    const modes = [...summary.fixModes.entries()].toSorted(
        (a, b) => b[1] - a[1],
    );
    const [best, ...others] = modes;
    if (!best)
        return { label: 'Solution', value: 'None', caption: 'No MSG_POS_LLH' };
    const [bestMode] = best;
    if (others.length === 0)
        return {
            label: 'Solution',
            value: sbpFixModeName(bestMode),
            caption: summary.truncated
                ? `all ${formatCount(summary.positions)} sampled solutions`
                : `all ${formatCount(summary.positions)} solutions`,
            alert: bestMode === 0,
        };
    const share = ([mode, count]: [number, number]): string =>
        `${sbpFixModeName(mode)} ${percent(count, summary.positions)}`;
    const caption = others.map((entry) => share(entry)).join(' · ');
    return {
        label: 'Solution',
        value: share(best),
        caption: summary.truncated ? `${caption} · sampled` : caption,
    };
};

/**
 * Whether the uncorrected single-point solution can be computed again
 * offline: that takes the raw observations and broadcast ephemerides of
 * GPS or Galileo. Observations without a single signal mean the receiver
 * tracked no satellite, which explains a log without a fix.
 */
const rawObservationsFact = computed<Fact>(() => {
    const observations = countOfSbpType(SBP_MSG_OBS);
    const summary = properties.sbpSummary;
    if (
        observations > 0 &&
        summary &&
        summary.observations > 0 &&
        summary.observationsWithSignals === 0
    )
        return {
            label: 'Raw observations',
            value: 'No satellites tracked',
            caption: summary.truncated
                ? 'every sampled MSG_OBS is empty'
                : 'every MSG_OBS is empty',
            alert: true,
        };
    const constellations = [...SBP_EPHEMERIS_TYPES]
        .filter(([type]) => countOfSbpType(type) > 0)
        .map(([, name]) => name);
    const recomputable =
        observations > 0 &&
        (constellations.includes('GPS') || constellations.includes('Galileo'));
    const caption = [
        observations > 0
            ? `${formatCount(observations)} MSG_OBS`
            : 'no MSG_OBS',
        constellations.length > 0
            ? `${constellations.join(', ')} ephemerides`
            : 'no ephemerides',
    ].join(' · ');
    let value = 'None';
    if (recomputable) value = 'SPP can be recomputed';
    else if (observations > 0) value = 'No GPS or Galileo ephemerides';
    return {
        label: 'Raw observations',
        value,
        caption,
        alert: !recomputable,
    };
});

const sbpFacts = computed<Fact[]>(() => {
    const summary = properties.sbpSummary;
    return [
        fixModeFact(summary),
        {
            label: 'Messages',
            value: `${formatCount(total.value)} · ${plural(properties.topics.length, 'type')}`,
            caption: 'whole file',
        },
        {
            ...trackFact(summary),
            caption: summary?.truncated
                ? 'MSG_POS_LLH, sampled across the file'
                : 'MSG_POS_LLH',
        },
        rawObservationsFact.value,
    ];
});

const facts = computed(() => {
    switch (properties.format) {
        case 'novatel': {
            return novatelFacts.value;
        }
        case 'sbp': {
            return sbpFacts.value;
        }
        default: {
            return textFacts.value;
        }
    }
});
</script>

<style scoped>
.log-facts {
    border: 1px solid #e0e0e0;
}

.log-facts__item {
    padding: 12px 16px;
    min-width: 0;
    border-right: 1px solid #e0e0e0;
}

.log-facts__item:last-child {
    border-right: 0;
}

.log-facts__value {
    font-size: 14.5px;
    font-weight: 500;
}

@media (max-width: 1023px) {
    .log-facts__item {
        border-right: 0;
        border-bottom: 1px solid #e0e0e0;
    }

    .log-facts__item:last-child {
        border-bottom: 0;
    }
}
</style>
