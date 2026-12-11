<template>
    <div class="search-panel q-pa-md bg-grey-1 rounded-borders">
        <div class="search-panel__row">
            <div v-if="$slots.start" class="search-panel__start">
                <slot name="start" />
            </div>
            <div class="search-panel__search">
                <slot />
            </div>
            <div v-if="$slots.actions" class="search-panel__actions">
                <slot name="actions" />
            </div>
        </div>
        <slot name="below" />
    </div>
</template>

<script setup lang="ts">
/**
 * The bordered panel above a table: the search field takes the free width,
 * filters go before it (`start`), buttons after it (`actions`) and expanded
 * filter controls under it (`below`).
 */
</script>

<style scoped>
.search-panel {
    border: 1px solid #e0e0e0;
}

/*
 * The row keeps 40px even when its controls are smaller, so a
 * `table-selection-bar` with `replaces-search-panel` matches its height.
 */
.search-panel__row {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 40px;
}

.search-panel__start,
.search-panel__actions {
    display: flex;
    flex: 0 0 auto;
    align-items: center;
    gap: 8px;
}

.search-panel__search {
    flex: 1 1 auto;
    min-width: 0;
}

/*
 * Below 1024px the search field takes a row of its own and the other
 * controls wrap under it with comfortable touch targets.
 */
@media (max-width: 1023px) {
    .search-panel__row {
        flex-wrap: wrap;
    }

    .search-panel__search {
        order: -1;
        flex: 1 0 100%;
    }

    .search-panel__start,
    .search-panel__actions {
        flex-wrap: wrap;
    }

    .search-panel__actions {
        margin-left: auto;
    }

    .search-panel__start :deep(.q-btn),
    .search-panel__actions :deep(.q-btn) {
        min-height: 40px;
        min-width: 40px;
    }
}
</style>
