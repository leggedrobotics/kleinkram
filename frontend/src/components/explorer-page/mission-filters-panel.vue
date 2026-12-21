<template>
    <q-slide-transition>
        <div v-if="expanded" class="mission-filters">
            <q-separator class="q-my-sm" />
            <div v-if="rows.length === 0" class="text-secondary q-mb-sm">
                No filters yet. Add one for any column.
            </div>
            <div v-else class="mission-filters__rows">
                <mission-filter-row
                    v-for="row in rows"
                    :key="row.column.key"
                    :column="row.column"
                    :condition="filters[row.column.key] ?? {}"
                    @update:condition="
                        (condition) => setCondition(row.column.key, condition)
                    "
                    @remove="() => remove(row.column.key)"
                />
            </div>
            <div class="row items-center q-mt-sm">
                <q-btn
                    flat
                    no-caps
                    dense
                    icon="sym_o_add"
                    label="Add filter"
                    class="text-link-primary"
                >
                    <q-menu
                        v-model="menuOpen"
                        style="min-width: 260px"
                        @hide="clearSearch"
                    >
                        <div class="q-pa-sm">
                            <q-input
                                v-model="search"
                                dense
                                outlined
                                autofocus
                                color="button-primary"
                                placeholder="Search columns"
                                aria-label="Search columns"
                                autocomplete="off"
                                @keydown.enter.prevent="addFirstResult"
                            >
                                <template #prepend>
                                    <q-icon name="sym_o_search" />
                                </template>
                            </q-input>
                        </div>
                        <q-list dense class="mission-filters__menu">
                            <q-item v-if="availableColumns.length === 0">
                                <q-item-section class="text-secondary">
                                    No columns found
                                </q-item-section>
                            </q-item>
                            <template
                                v-for="(column, index) in availableColumns"
                                :key="column.key"
                            >
                                <q-item-label
                                    v-if="
                                        isMetadata(column) &&
                                        (index === 0 ||
                                            !isMetadata(
                                                availableColumns[index - 1],
                                            ))
                                    "
                                    header
                                >
                                    Metadata
                                </q-item-label>
                                <q-item
                                    clickable
                                    @click="() => add(column.key)"
                                >
                                    <q-item-section>
                                        {{ column.label }}
                                    </q-item-section>
                                </q-item>
                            </template>
                        </q-list>
                    </q-menu>
                </q-btn>
                <q-space />
                <q-btn
                    v-if="rows.length > 0"
                    flat
                    no-caps
                    dense
                    label="Clear filters"
                    class="text-link-primary"
                    @click="clear"
                />
            </div>
        </div>
    </q-slide-transition>
    <div
        v-if="!expanded && chips.length > 0"
        class="mission-filters__chips q-mt-sm"
    >
        <q-chip
            v-for="chip in chips"
            :key="chip.key"
            removable
            clickable
            dense
            square
            color="grey-3"
            text-color="grey-10"
            icon="sym_o_filter_alt"
            :label="chip.label"
            :aria-label="`Filter ${chip.label}`"
            @click="expand"
            @remove="() => remove(chip.key)"
        />
        <q-btn
            flat
            no-caps
            dense
            label="Clear filters"
            class="text-link-primary"
            @click="clear"
        />
    </div>
</template>

<script setup lang="ts">
import type { MissionColumnFilter } from '@kleinkram/api-dto/types/mission/mission-query.dto';
import MissionFilterRow from 'components/explorer-page/mission-filter-row.vue';
import {
    activeCondition,
    describeFilter,
    METADATA_FILTER_PREFIX,
    type FilterableColumn,
    type MissionFilters,
} from 'src/services/mission-filters';
import { computed, ref } from 'vue';

const properties = defineProps<{
    /** Every column that can be filtered by, in the order to offer them. */
    columns: FilterableColumn[];
    expanded: boolean;
}>();

const emit = defineEmits<{ 'update:expanded': [expanded: boolean] }>();

function expand(): void {
    emit('update:expanded', true);
}

const filters = defineModel<MissionFilters>('filters', { required: true });

/**
 * Rows added but not filled in yet. They hold no condition, so the filters
 * (and the URL) do not know them.
 */
const addedKeys = ref<string[]>([]);

const columnOf = (key: string): FilterableColumn | undefined =>
    properties.columns.find((column) => column.key === key);

const rows = computed(() =>
    [...new Set([...Object.keys(filters.value), ...addedKeys.value])].flatMap(
        (key) => {
            const column = columnOf(key);
            return column ? [{ column }] : [];
        },
    ),
);

/**
 * A filter of a link can name a metadata field the project lacks. It filters
 * nothing, but stays in the URL, so it gets a chip to remove it.
 */
const chips = computed(() =>
    Object.entries(filters.value).map(([key, condition]) => {
        const column = columnOf(key);
        return {
            key,
            label: column
                ? describeFilter(column, condition)
                : `${key.replace(METADATA_FILTER_PREFIX, '')} (no field of this project)`,
        };
    }),
);

const isMetadata = (column: FilterableColumn | undefined): boolean =>
    column?.key.startsWith(METADATA_FILTER_PREFIX) ?? false;

const menuOpen = ref(false);
const search = ref('');

function clearSearch(): void {
    search.value = '';
}

const availableColumns = computed(() => {
    const shown = new Set(rows.value.map((row) => row.column.key));
    const term = search.value.trim().toLowerCase();
    return properties.columns.filter(
        (column) =>
            !shown.has(column.key) && column.label.toLowerCase().includes(term),
    );
});

function add(key: string): void {
    addedKeys.value = [...addedKeys.value, key];
    menuOpen.value = false;
}

function addFirstResult(): void {
    const first = availableColumns.value[0];
    if (first) add(first.key);
}

function setCondition(key: string, condition: MissionColumnFilter): void {
    const active = activeCondition(condition);
    const next = { ...filters.value };
    if (active) {
        next[key] = active;
    } else {
        // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
        delete next[key];
        if (!addedKeys.value.includes(key)) {
            addedKeys.value = [...addedKeys.value, key];
        }
    }
    filters.value = next;
}

function remove(key: string): void {
    addedKeys.value = addedKeys.value.filter((added) => added !== key);
    filters.value = Object.fromEntries(
        Object.entries(filters.value).filter(
            ([filterKey]) => filterKey !== key,
        ),
    );
}

function clear(): void {
    addedKeys.value = [];
    filters.value = {};
}
</script>

<style scoped>
.mission-filters__rows {
    display: flex;
    flex-direction: column;
    gap: 8px;
}

.mission-filters__menu {
    max-height: 320px;
    overflow-y: auto;
}

.mission-filters__chips {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
}
</style>
