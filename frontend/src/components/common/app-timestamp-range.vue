<template>
    <span v-if="start" class="app-timestamp">
        {{ formatRecordedRange(start, end, withTimes) }}
        <span v-if="showSpan" class="app-timestamp__span"> · {{ span }} </span>
        <q-tooltip>
            <div class="app-timestamp__grid">
                <template v-if="end && end.getTime() !== start.getTime()">
                    <span class="app-timestamp__label">Start</span>
                    <span>
                        {{ formatLocalWithZone(start) }}
                        ({{ formatUtcIso(start) }})
                    </span>
                    <span class="app-timestamp__label">End</span>
                    <span>
                        {{ formatLocalWithZone(end) }}
                        ({{ formatUtcIso(end) }})
                    </span>
                    <template v-if="span">
                        <span class="app-timestamp__label">Span</span>
                        <span>{{ span }}</span>
                    </template>
                </template>
                <template v-else>
                    <span class="app-timestamp__label">Local</span>
                    <span>{{ formatLocalWithZone(start, true) }}</span>
                    <span class="app-timestamp__label">UTC</span>
                    <span>{{ formatUtcIso(start) }}</span>
                </template>
            </div>
        </q-tooltip>
    </span>
    <span v-else class="app-timestamp app-timestamp--unknown">
        &ndash;
        <q-tooltip v-if="unknownReason">{{ unknownReason }}</q-tooltip>
    </span>
</template>

<script setup lang="ts">
import {
    DateInput,
    formatDuration,
    formatLocalWithZone,
    formatRecordedRange,
    formatUtcIso,
    isSameLocalDay,
    toValidDate,
} from 'src/services/date-formating';
import { computed } from 'vue';

/**
 * A recorded span in the viewer's local time, e.g. `14.03.2024 09:12–10:45`
 * or `02.07.2023 – 04.07.2023`. The tooltip shows both ends to the second
 * with their zone and UTC time.
 */
const props = defineProps<{
    start: DateInput;
    end?: DateInput;
    /**
     * For headers: times on multi-day spans as well, and the length of a
     * span within one day after it (`· 1h 33m`)
     */
    withTimes?: boolean;
    /** Tooltip of the dash when the span is unknown */
    unknownReason?: string | undefined;
}>();

const start = computed(() => toValidDate(props.start));
const end = computed(() => toValidDate(props.end));

const span = computed(() => {
    if (!start.value || !end.value) return;
    const seconds = (end.value.getTime() - start.value.getTime()) / 1000;
    return seconds > 0 ? formatDuration(seconds) : undefined;
});

/** A header adds the length only where both times are on one day */
const showSpan = computed(
    () =>
        props.withTimes &&
        !!span.value &&
        !!start.value &&
        !!end.value &&
        isSameLocalDay(start.value, end.value),
);
</script>
