/**
 * The page sizes every table offers. There is no "All": on a server list it
 * would load the whole table, and on a client table 100 rows is already more
 * than fits on a screen.
 */
export const TABLE_PAGE_SIZE_OPTIONS = [10, 25, 50, 100] as const;

const STORAGE_PREFIX = 'kleinkram:table-page-size:';

const isPageSize = (value: unknown): value is number =>
    typeof value === 'number' && Number.isInteger(value) && value > 0;

/** The page size the user last picked for this table, if any. */
export function loadTablePageSize(tableId: string): number | undefined {
    try {
        const raw = localStorage.getItem(STORAGE_PREFIX + tableId);
        if (raw === null) return undefined;
        const parsed = Number(raw);
        return isPageSize(parsed) ? parsed : undefined;
    } catch {
        // Storage can be blocked (private mode, disabled site data).
        return undefined;
    }
}

export function saveTablePageSize(tableId: string, size: number): void {
    if (!isPageSize(size)) return;
    try {
        localStorage.setItem(STORAGE_PREFIX + tableId, String(size));
    } catch {
        // Not remembering the choice is fine; the table still works.
    }
}

/**
 * The options shown in the page-size menu. A page size that is not one of
 * the options (an old link with `?rowsPerPage=20`) stays selectable, in
 * order, instead of jumping to the top of the menu.
 */
export function pageSizeOptions(current: number | undefined): number[] {
    const options: number[] = [...TABLE_PAGE_SIZE_OPTIONS];
    if (isPageSize(current) && !options.includes(current)) {
        options.push(current);
        options.sort((a, b) => a - b);
    }
    return options;
}

export { DEFAULT_PAGINATION_SIZE as DEFAULT_TABLE_PAGE_SIZE } from 'src/constants';
