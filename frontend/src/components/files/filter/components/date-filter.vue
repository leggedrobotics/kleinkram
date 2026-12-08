<template>
    <div class="column q-gutter-y-xs">
        <label class="text-weight-bold">Date Range</label>
        <div class="row items-center q-gutter-sm">
            <q-btn-toggle
                v-model="dateField"
                :options="dateFieldOptions"
                unelevated
                dense
                no-caps
                size="sm"
                padding="2px 8px"
                class="date-field-toggle"
                toggle-color="white"
                toggle-text-color="grey-10"
                color="grey-2"
                text-color="grey-8"
            />
            <SelectionButtonGroup
                :options="options"
                :model-value="dateShortcutState"
                type="single"
                @update:model-value="onDateSelectionUpdate"
            />
        </div>
        <q-slide-transition>
            <div v-if="showDateInputs" class="row q-gutter-x-sm date-inputs">
                <div class="col">
                    <q-input
                        :model-value="startDateProxy"
                        label="Start Date"
                        dense
                        outlined
                        readonly
                        @update:model-value="updateStartDateProxy"
                    >
                        <template #append>
                            <q-icon name="sym_o_event" class="cursor-pointer">
                                <q-popup-proxy
                                    cover
                                    transition-show="scale"
                                    transition-hide="scale"
                                >
                                    <q-date
                                        :model-value="startDateProxy"
                                        :mask="dateMaskDateOnly"
                                        color="button-primary"
                                        @update:model-value="handleDateUpdate"
                                    >
                                        <div
                                            class="row items-center justify-end"
                                        >
                                            <q-btn
                                                v-close-popup
                                                label="Close"
                                                color="primary"
                                                flat
                                            />
                                        </div>
                                    </q-date>
                                </q-popup-proxy>
                            </q-icon>
                        </template>
                    </q-input>
                </div>
                <div class="col">
                    <q-input
                        :model-value="endDateProxy"
                        label="End Date"
                        dense
                        outlined
                        readonly
                        @update:model-value="updateEndDateProxy"
                    >
                        <template #append>
                            <q-icon name="sym_o_event" class="cursor-pointer">
                                <q-popup-proxy
                                    cover
                                    transition-show="scale"
                                    transition-hide="scale"
                                >
                                    <q-date
                                        :model-value="endDateProxy"
                                        :mask="dateMaskDateOnly"
                                        color="button-primary"
                                        @update:model-value="updateEndDateProxy"
                                    >
                                        <div
                                            class="row items-center justify-end"
                                        >
                                            <q-btn
                                                v-close-popup
                                                label="Close"
                                                color="primary"
                                                flat
                                            />
                                        </div>
                                    </q-date>
                                </q-popup-proxy>
                            </q-icon>
                        </template>
                    </q-input>
                </div>
            </div>
        </q-slide-transition>
    </div>
</template>

<script setup lang="ts">
import { DateField } from '@kleinkram/shared';
import SelectionButtonGroup from 'components/common/selection-button-group.vue';
import { DEFAULT_STATE, FilterState } from 'src/composables/use-file-filter';
import { FileSearchContextData } from 'src/composables/use-file-search';
import { formatDay } from 'src/services/date-formating';
import { computed, PropType, ref, toRef } from 'vue';

const props = defineProps({
    state: {
        type: Object as PropType<FilterState>,
        required: true,
    },
    context: {
        type: Object as PropType<FileSearchContextData>,
        required: true,
    },
});

const startDatesReference = toRef(props.state, 'startDates');
const endDatesReference = toRef(props.state, 'endDates');
const dateField = toRef(props.state, 'dateField');

const dateMaskDateOnly = 'DD.MM.YYYY';

const dateFieldOptions = [
    { label: 'Recorded', value: DateField.RECORDED },
    { label: 'Uploaded', value: DateField.UPLOADED },
];

const options = [
    {
        label: 'All',
        value: 'all',
        special: true,
    },
    { label: 'Today', value: 'today' },
    {
        label: 'Last 7 days',
        value: '7days',
    },
    {
        label: 'Last month',
        value: 'lastmonth',
    },
    {
        label: 'YTD',
        value: 'ytd',
        tooltip: 'Year to date',
    },
    {
        label: 'Custom',
        value: 'custom',
        icon: 'sym_o_calendar_month',
    },
];

type Shortcut = 'today' | '7days' | 'lastmonth' | 'ytd';

/** The first day of a shortcut range; every shortcut ends today */
function shortcutStart(type: Shortcut): Date {
    const start = new Date();
    switch (type) {
        case 'today': {
            break;
        }
        case '7days': {
            start.setDate(start.getDate() - 7);
            break;
        }
        case 'lastmonth': {
            start.setMonth(start.getMonth() - 1);
            break;
        }
        case 'ytd': {
            start.setMonth(0, 1);
            break;
        }
    }
    return start;
}

/** The day part, as older links also carry a time */
const dayOf = (value: string): string => value.split(' ')[0] ?? '';

const dateShortcutState = computed(() => {
    const startDay = dayOf(startDatesReference.value);
    const endDay = dayOf(endDatesReference.value);
    if (!startDay && !endDay) return 'all';
    if (endDay !== formatDay(new Date())) return 'custom';

    const shortcuts: Shortcut[] = ['today', '7days', 'lastmonth', 'ytd'];
    return (
        shortcuts.find((type) => formatDay(shortcutStart(type)) === startDay) ??
        'custom'
    );
});

const showDateInputs = ref(false);

function applyShortcut(type: Shortcut | 'all') {
    if (type === 'all') {
        const defaultState = DEFAULT_STATE();
        startDatesReference.value = defaultState.startDates;
        endDatesReference.value = defaultState.endDates;
        return;
    }
    startDatesReference.value = formatDay(shortcutStart(type));
    endDatesReference.value = formatDay(new Date());
}

function onDateSelectionUpdate(
    value: string | string[] | number | number[] | null,
) {
    if (Array.isArray(value) || value === null || typeof value === 'number')
        return;
    if (value === 'custom') {
        showDateInputs.value = !showDateInputs.value;
    } else {
        applyShortcut(value as Shortcut | 'all');
        showDateInputs.value = false;
    }
}

// The fields hold whole local days; the query turns them into the first and
// the last millisecond of those days.
const startDateProxy = computed({
    get: () => dayOf(startDatesReference.value),
    set: (v) => {
        if (v) startDatesReference.value = v;
    },
});
const endDateProxy = computed({
    get: () => dayOf(endDatesReference.value),
    set: (v) => {
        if (v) endDatesReference.value = v;
    },
});

function updateStartDateProxy(v: unknown) {
    startDateProxy.value = (v as string) || '';
}

function handleDateUpdate(v: string | null) {
    startDateProxy.value = v ?? '';
}

function updateEndDateProxy(v: unknown) {
    endDateProxy.value = (v as string) || '';
}
</script>

<style scoped>
.date-field-toggle {
    border: 1px solid #e0e0e0;
}

/*
 * Two 150px-wide date fields next to each other are unusable on a phone,
 * so they are stacked. The gutter's negative margin is reset as well.
 */
@media (max-width: 599px) {
    .date-inputs {
        flex-direction: column;
        margin-left: 0;
    }

    .date-inputs > .col {
        width: 100%;
        margin-left: 0;
    }

    .date-inputs > .col + .col {
        margin-top: 8px;
    }
}
</style>
