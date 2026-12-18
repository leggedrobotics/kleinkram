<template>
    <div class="mission-filter-row">
        <div class="mission-filter-row__label">{{ column.label }}</div>
        <q-select
            v-if="column.nullable"
            :model-value="mode"
            :options="modeOptions"
            emit-value
            map-options
            dense
            outlined
            options-dense
            color="button-primary"
            class="mission-filter-row__mode"
            :aria-label="`How to filter ${column.label}`"
            @update:model-value="setMode"
        />
        <div v-if="mode === 'value'" class="mission-filter-row__inputs">
            <q-input
                v-if="column.kind === 'text'"
                :model-value="condition.contains ?? ''"
                dense
                outlined
                clearable
                debounce="300"
                color="button-primary"
                placeholder="Contains"
                :aria-label="`${column.label} contains`"
                @update:model-value="onContains"
            />
            <template v-else-if="column.kind === 'number'">
                <q-input
                    :model-value="condition.min ?? null"
                    type="number"
                    dense
                    outlined
                    debounce="300"
                    color="button-primary"
                    placeholder="Min"
                    :aria-label="`Minimum ${column.label}`"
                    @update:model-value="onMin"
                />
                <q-input
                    :model-value="condition.max ?? null"
                    type="number"
                    dense
                    outlined
                    debounce="300"
                    color="button-primary"
                    placeholder="Max"
                    :aria-label="`Maximum ${column.label}`"
                    @update:model-value="onMax"
                />
            </template>
            <template v-else-if="column.kind === 'size'">
                <q-input
                    :model-value="inUnit(condition.min)"
                    type="number"
                    dense
                    outlined
                    debounce="300"
                    color="button-primary"
                    placeholder="Min"
                    aria-label="Minimum size"
                    @update:model-value="onSizeMin"
                />
                <q-input
                    :model-value="inUnit(condition.max)"
                    type="number"
                    dense
                    outlined
                    debounce="300"
                    color="button-primary"
                    placeholder="Max"
                    aria-label="Maximum size"
                    @update:model-value="onSizeMax"
                />
                <q-select
                    v-model="sizeUnit"
                    :options="SIZE_UNITS"
                    emit-value
                    map-options
                    dense
                    outlined
                    options-dense
                    color="button-primary"
                    class="mission-filter-row__unit"
                    aria-label="Size unit"
                    @update:model-value="onUnitChange"
                />
            </template>
            <template
                v-else-if="
                    column.kind === 'instant' ||
                    column.kind === 'recording' ||
                    column.kind === 'calendarDate'
                "
            >
                <q-input
                    v-for="bound in DATE_BOUNDS"
                    :key="bound.key"
                    :model-value="formatDay(condition[bound.key])"
                    dense
                    outlined
                    readonly
                    color="button-primary"
                    :placeholder="bound.label"
                    :aria-label="`${column.label} ${bound.label.toLowerCase()}`"
                >
                    <template #append>
                        <!-- Quasar hides the clear icon of a readonly field -->
                        <q-btn
                            v-if="condition[bound.key]"
                            flat
                            round
                            dense
                            size="sm"
                            icon="sym_o_close"
                            :aria-label="`Clear ${column.label} ${bound.label.toLowerCase()}`"
                            @click.stop="() => setBound(bound.key, null)"
                        />
                        <q-icon name="sym_o_event" class="cursor-pointer">
                            <q-popup-proxy
                                cover
                                transition-show="scale"
                                transition-hide="scale"
                            >
                                <q-date
                                    :model-value="condition[bound.key] ?? null"
                                    mask="YYYY-MM-DD"
                                    color="button-primary"
                                    @update:model-value="
                                        (value: string | null) =>
                                            setBound(bound.key, value)
                                    "
                                >
                                    <div class="row items-center justify-end">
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
            </template>
            <q-btn-toggle
                v-else-if="column.kind === 'boolean'"
                :model-value="condition.equals ?? null"
                :options="[
                    { label: 'True', value: true },
                    { label: 'False', value: false },
                ]"
                unelevated
                dense
                no-caps
                padding="4px 12px"
                toggle-color="button-primary"
                color="grey-2"
                text-color="grey-8"
                :aria-label="column.label"
                @update:model-value="onEquals"
            />
            <q-btn-toggle
                v-else-if="column.kind === 'completeness'"
                :model-value="completeness"
                :options="[
                    { label: 'Complete', value: 'complete' },
                    { label: 'Incomplete', value: 'incomplete' },
                ]"
                unelevated
                dense
                no-caps
                padding="4px 12px"
                toggle-color="button-primary"
                color="grey-2"
                text-color="grey-8"
                :aria-label="column.label"
                @update:model-value="setCompleteness"
            />
        </div>
        <q-btn
            flat
            round
            dense
            icon="sym_o_delete"
            class="mission-filter-row__remove"
            :aria-label="`Remove filter ${column.label}`"
            @click="onRemove"
        />
    </div>
</template>

<script setup lang="ts">
import type { MissionColumnFilter } from '@kleinkram/api-dto/types/mission/mission-query.dto';
import type { FilterableColumn } from 'src/services/mission-filters';
import { computed, ref } from 'vue';

const properties = defineProps<{
    column: FilterableColumn;
    condition: MissionColumnFilter;
}>();

const emit = defineEmits<{
    'update:condition': [condition: MissionColumnFilter];
    remove: [];
}>();

type Mode = 'value' | 'set' | 'empty';

const VALUE_MODE_LABEL: Record<FilterableColumn['kind'], string> = {
    text: 'Contains',
    number: 'Between',
    size: 'Between',
    instant: 'Between',
    recording: 'Between',
    calendarDate: 'Between',
    boolean: 'Is',
    completeness: 'Is',
};

const modeOptions = computed(() => [
    { label: VALUE_MODE_LABEL[properties.column.kind], value: 'value' },
    { label: 'Has a value', value: 'set' },
    { label: 'Is empty', value: 'empty' },
]);

const mode = computed<Mode>(() => {
    if (properties.condition.isSet === true) return 'set';
    if (properties.condition.isSet === false) return 'empty';
    return 'value';
});

function setMode(value: Mode): void {
    if (value === 'value') {
        emit('update:condition', {});
        return;
    }
    emit('update:condition', { isSet: value === 'set' });
}

function update(change: Partial<MissionColumnFilter>): void {
    emit('update:condition', {
        ...properties.condition,
        isSet: undefined,
        ...change,
    });
}

function onRemove(): void {
    emit('remove');
}

const textOrUndefined = (value: string | number | null): string | undefined =>
    value === null || value === '' ? undefined : String(value);

const numberOrUndefined = (
    value: string | number | null,
): number | undefined => {
    if (value === null || value === '') return undefined;
    const number = Number(value);
    return Number.isFinite(number) ? number : undefined;
};

function onContains(value: string | number | null): void {
    update({ contains: textOrUndefined(value) });
}

function onMin(value: string | number | null): void {
    update({ min: numberOrUndefined(value) });
}

function onMax(value: string | number | null): void {
    update({ max: numberOrUndefined(value) });
}

function onEquals(value: boolean): void {
    update({ equals: value });
}

const SIZE_UNITS = [
    { label: 'KB', value: 1e3 },
    { label: 'MB', value: 1e6 },
    { label: 'GB', value: 1e9 },
    { label: 'TB', value: 1e12 },
];

/** The largest unit both bounds are whole numbers of, MB for none. */
const initialUnit = (): number => {
    const bounds = [properties.condition.min, properties.condition.max].filter(
        (value): value is number => value !== undefined && value > 0,
    );
    if (bounds.length === 0) return 1e6;
    const fitting = SIZE_UNITS.filter((unit) =>
        bounds.every((bound) => bound >= unit.value),
    );
    return fitting.at(-1)?.value ?? 1e3;
};

const sizeUnit = ref(initialUnit());
/** The unit the bounds were entered in, to keep them when it changes. */
let enteredUnit = sizeUnit.value;

const inUnit = (bytes: number | undefined): number | null =>
    bytes === undefined ? null : Number((bytes / sizeUnit.value).toFixed(3));

const bytesOrUndefined = (
    value: string | number | null,
): number | undefined => {
    const number = numberOrUndefined(value);
    return number === undefined
        ? undefined
        : Math.round(number * sizeUnit.value);
};

function onSizeMin(value: string | number | null): void {
    update({ min: bytesOrUndefined(value) });
}

function onSizeMax(value: string | number | null): void {
    update({ max: bytesOrUndefined(value) });
}

/** A new unit keeps the numbers that were typed, so the bounds scale. */
function onUnitChange(unit: number): void {
    const scale = (bytes: number | undefined): number | undefined =>
        bytes === undefined
            ? undefined
            : Math.round((bytes / enteredUnit) * unit);
    enteredUnit = unit;
    update({
        min: scale(properties.condition.min),
        max: scale(properties.condition.max),
    });
}

const DATE_BOUNDS = [
    { key: 'from', label: 'From' },
    { key: 'to', label: 'To' },
] as const;

function setBound(key: 'from' | 'to', day: string | null): void {
    update({ [key]: day ?? undefined });
}

const formatDay = (day: string | undefined): string => {
    if (!day) return '';
    const [year, month, date] = day.split('-');
    return `${date ?? ''}.${month ?? ''}.${year ?? ''}`;
};

const completeness = computed(() => {
    if (properties.condition.max === 0) return 'complete';
    if (properties.condition.min === 1) return 'incomplete';
    return null;
});

function setCompleteness(value: 'complete' | 'incomplete'): void {
    emit('update:condition', value === 'complete' ? { max: 0 } : { min: 1 });
}
</script>

<style scoped>
.mission-filter-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
}

.mission-filter-row__label {
    flex: 0 0 180px;
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.mission-filter-row__mode {
    flex: 0 0 150px;
}

.mission-filter-row__inputs {
    display: flex;
    flex: 1 1 320px;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
}

.mission-filter-row__inputs > .q-field {
    flex: 1 1 140px;
    max-width: 240px;
}

.mission-filter-row__inputs > .mission-filter-row__unit {
    flex: 0 0 84px;
}

.mission-filter-row__remove {
    margin-left: auto;
}

@media (max-width: 599px) {
    .mission-filter-row__label {
        flex-basis: 100%;
    }
}
</style>
