import { computed, ref, WritableComputedRef } from 'vue';
import { LocationQuery, useRoute, useRouter } from 'vue-router';

import {
    DEFAULT_TABLE_PAGE_SIZE,
    loadTablePageSize,
} from 'src/composables/use-table-page-size';

export interface UrlPagination {
    page: number;
    rowsPerPage: number;
    sortBy: string;
    descending: boolean;
}

interface UrlPaginationOptions {
    /** The `table-id` of the AppTable, whose remembered page size is used. */
    tableId: string;
    sortBy: string;
    descending?: boolean;
    /** Names the query keys (`membersPage`) when a page has several tables. */
    prefix?: string;
}

const parsePage = (value: LocationQuery[string] | undefined): number => {
    const page = Number(value);
    return Number.isInteger(page) && page > 0 ? page : 1;
};

/**
 * Pagination of a table that keeps its page and sorting in the URL, so Back
 * from a row's page lands on the page the user left. The page size stays out
 * of the URL: AppTable remembers it per table.
 */
export function useUrlPagination(options: UrlPaginationOptions): {
    pagination: WritableComputedRef<UrlPagination>;
    resetPage: (filterQuery?: Record<string, string | undefined>) => void;
} {
    const route = useRoute();
    const router = useRouter();

    const key = (name: string): string =>
        options.prefix
            ? options.prefix + name.charAt(0).toUpperCase() + name.slice(1)
            : name;
    const pageKey = key('page');
    const sortByKey = key('sortBy');
    const descendingKey = key('descending');
    const defaultDescending = options.descending ?? false;

    // Starts at the remembered size, so AppTable does not reset the page
    // from the URL to 1 when it applies that size on mount.
    const rowsPerPage = ref(
        loadTablePageSize(options.tableId) ?? DEFAULT_TABLE_PAGE_SIZE,
    );

    const pagination = computed<UrlPagination>({
        get: () => {
            const sortBy = route.query[sortByKey];
            const descending = route.query[descendingKey];
            return {
                page: parsePage(route.query[pageKey]),
                rowsPerPage: rowsPerPage.value,
                sortBy: typeof sortBy === 'string' ? sortBy : options.sortBy,
                descending:
                    typeof descending === 'string'
                        ? descending === 'true'
                        : defaultDescending,
            };
        },
        set: (next) => {
            // QTable clears the sort on a third click on a column header,
            // which returns the table to its default order.
            const cleared = (next.sortBy as string | null) === null;
            const sortBy = cleared ? options.sortBy : next.sortBy;
            const descending = cleared ? defaultDescending : next.descending;
            const current = pagination.value;
            const orderChanged =
                sortBy !== current.sortBy ||
                descending !== current.descending ||
                next.rowsPerPage !== current.rowsPerPage;
            rowsPerPage.value = next.rowsPerPage;
            void writeQuery(
                {
                    [pageKey]:
                        orderChanged || next.page <= 1 ? undefined : next.page,
                    [sortByKey]: sortBy === options.sortBy ? undefined : sortBy,
                    [descendingKey]:
                        descending === defaultDescending
                            ? undefined
                            : descending,
                },
                'push',
            );
        },
    });

    async function writeQuery(
        values: Record<string, string | number | boolean | undefined>,
        mode: 'push' | 'replace',
    ): Promise<void> {
        const query: LocationQuery = Object.fromEntries(
            Object.entries(route.query).filter(([name]) => !(name in values)),
        );
        for (const [name, value] of Object.entries(values)) {
            if (value !== undefined) query[name] = String(value);
        }
        const unchanged = Object.keys(values).every(
            (name) => query[name] === route.query[name],
        );
        if (unchanged) return;
        await router[mode]({ query });
    }

    /**
     * Back to page 1 after a filter change. `filterQuery` keeps the filter in
     * the URL too. Replaces the history entry, so typing a search does not
     * add one per keystroke.
     */
    function resetPage(
        filterQuery: Record<string, string | undefined> = {},
    ): void {
        void writeQuery({ ...filterQuery, [pageKey]: undefined }, 'replace');
    }

    return { pagination, resetPage };
}
