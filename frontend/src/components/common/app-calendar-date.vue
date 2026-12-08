<template>
    <span v-if="calendarDate" class="app-timestamp">
        {{ formatCalendarDate(calendarDate) }}
        <q-tooltip>{{ calendarDate }} (date only)</q-tooltip>
    </span>
    <span v-else class="app-timestamp app-timestamp--unknown">&ndash;</span>
</template>

<script setup lang="ts">
import {
    formatCalendarDate,
    toCalendarDate,
} from 'src/services/date-formating';
import { computed } from 'vue';

/**
 * A DATE metadata value: a calendar day with no time and no zone, shown as
 * `12.02.2023` wherever the viewer is.
 */
const props = defineProps<{ value: unknown }>();

const calendarDate = computed(() => toCalendarDate(props.value));
</script>
