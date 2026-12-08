<template>
    <span v-if="date" class="app-timestamp">
        {{ formatDate(date) }}
        <q-tooltip>
            <div class="app-timestamp__grid">
                <span class="app-timestamp__label">Local</span>
                <span>{{ formatLocalWithZone(date, true) }}</span>
                <span class="app-timestamp__label">UTC</span>
                <span>{{ formatUtcIso(date) }}</span>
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
    formatDate,
    formatLocalWithZone,
    formatUtcIso,
    toValidDate,
} from 'src/services/date-formating';
import { computed } from 'vue';

/**
 * An instant in the viewer's local time (`14.03.2024 09:12`). The tooltip adds
 * the seconds, the zone and the UTC time; an unknown instant is a muted dash.
 */
const props = defineProps<{
    value: DateInput;
    /** Tooltip of the dash when the value is unknown */
    unknownReason?: string | undefined;
}>();

const date = computed(() => toValidDate(props.value));
</script>
