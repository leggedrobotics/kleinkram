<template>
    <q-table
        ref="table"
        :pagination="effectivePagination"
        :rows-per-page-options="rowsPerPageOptions"
        rows-per-page-label="Rows per page"
        :pagination-label="paginationLabel"
        @update:pagination="onUpdatePagination"
        @request="onRequest"
    >
        <template v-for="(_, name) in $slots" #[name]="scope">
            <slot :name="name" v-bind="scope ?? {}" />
        </template>
        <template v-if="!$slots['no-data']" #no-data="{ message }">
            <div class="app-table__empty">
                <q-icon name="sym_o_inbox" size="32px" />
                <span>{{ message }}</span>
            </div>
        </template>
    </q-table>
</template>

<script setup lang="ts">
/**
 * QTable with the pagination rules every table in the app shares:
 *
 * - One set of page sizes (10, 25, 50, 100), default 25, no "All".
 * - When every row fits on the smallest page, the footer shows only the
 *   count ("6 rows"); the page-size menu and the arrows appear once there is
 *   something to page through. On phones the menu is left out entirely.
 * - With a `table-id`, the page size the user picks is remembered per table
 *   in localStorage. A `?rowsPerPage=` in the URL of a server-paginated list
 *   wins over the remembered value, so shared links keep their page size.
 *
 * Everything else (props, slots, events) goes straight to QTable. Use
 * `v-model:pagination` and `@request` exactly as on QTable.
 */
import { QTable, useQuasar } from 'quasar';
import {
    DEFAULT_TABLE_PAGE_SIZE,
    loadTablePageSize,
    pageSizeOptions,
    saveTablePageSize,
    TABLE_PAGE_SIZE_OPTIONS,
} from 'src/composables/use-table-page-size';
import {
    computed,
    getCurrentInstance,
    onMounted,
    ref,
    useTemplateRef,
} from 'vue';
import { useRoute } from 'vue-router';

type Pagination = NonNullable<QTable['pagination']>;
type RequestProperties = Parameters<NonNullable<QTable['onRequest']>>[0];

const properties = defineProps<{
    /** QTable's pagination; bind with `v-model:pagination`. */
    pagination?: Pagination;
    /** Remembers the chosen page size under this id. */
    tableId?: string;
}>();

const emit = defineEmits(['update:pagination', 'request']);

const $q = useQuasar();
const route = useRoute();
const table = useTemplateRef<QTable>('table');

const isServerSide = (): boolean =>
    properties.pagination?.rowsNumber !== undefined;

const storedPageSize = properties.tableId
    ? loadTablePageSize(properties.tableId)
    : undefined;

// A parent that passes `:pagination` without listening for updates only
// sets the starting state, like on QTable; the table then pages on its own.
const isControlled =
    getCurrentInstance()?.vnode.props?.['onUpdate:pagination'] !== undefined;

const innerPagination = ref<Pagination>({
    page: 1,
    rowsPerPage: storedPageSize ?? DEFAULT_TABLE_PAGE_SIZE,
    ...(isControlled ? {} : properties.pagination),
});

const effectivePagination = computed<Pagination>(() =>
    isControlled
        ? { ...innerPagination.value, ...properties.pagination }
        : innerPagination.value,
);

let lastPageSize = effectivePagination.value.rowsPerPage;

function rememberPageSize(pagination: Pagination): void {
    const size = pagination.rowsPerPage;
    if (size === undefined || size === lastPageSize) return;
    lastPageSize = size;
    if (properties.tableId) saveTablePageSize(properties.tableId, size);
}

function onUpdatePagination(pagination: Pagination): void {
    innerPagination.value = pagination;
    rememberPageSize(pagination);
    emit('update:pagination', pagination);
}

function onRequest(requestProperties: RequestProperties): void {
    rememberPageSize(requestProperties.pagination);
    emit('request', requestProperties);
}

onMounted(() => {
    if (storedPageSize === undefined) return;
    if (effectivePagination.value.rowsPerPage === storedPageSize) return;
    if (isServerSide() && route.query.rowsPerPage !== undefined) return;
    // Goes through QTable, so a server list fetches the page and a client
    // table updates its v-model like after a pick in the menu.
    table.value?.setPagination({ page: 1, rowsPerPage: storedPageSize });
});

const totalRows = computed<number>(() => {
    if (isServerSide()) return properties.pagination?.rowsNumber ?? 0;
    return table.value?.computedRowsNumber ?? 0;
});

const isSinglePage = computed(() => {
    const size = effectivePagination.value.rowsPerPage ?? 0;
    return size === 0 || totalRows.value <= size;
});

// Quasar hides the menu when there is at most one option.
const rowsPerPageOptions = computed<number[]>(() => {
    if ($q.screen.xs) return [];
    if (totalRows.value <= TABLE_PAGE_SIZE_OPTIONS[0]) return [];
    return pageSizeOptions(effectivePagination.value.rowsPerPage);
});

function paginationLabel(
    firstRow: number,
    lastRow: number,
    total: number,
): string {
    if (isSinglePage.value) {
        return `${String(total)} ${total === 1 ? 'row' : 'rows'}`;
    }
    return `${String(firstRow)}–${String(lastRow)} of ${String(total)}`;
}

defineExpose({ table });
</script>

<style scoped>
/* Quasar's default empty row shows a warning icon; an empty list is no error. */
.app-table__empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    width: 100%;
    padding: 32px 16px;
    color: #525252;
    font-size: 14px;
}
</style>
