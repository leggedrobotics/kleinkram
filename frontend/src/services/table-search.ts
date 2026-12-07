interface SearchableColumn {
    field?: unknown;
    format?: unknown;
}

/**
 * The rows with a cell that contains `term`, ignoring case, the way QTable's
 * `filter` prop matches.
 *
 * QTable jumps back to page 1 whenever `filter` changes, also when Back
 * restores the search together with a page from the URL, so a table with
 * its page in the URL filters its rows with this instead.
 */
export function searchRows<Row>(
    rows: Row[],
    term: string,
    columns: readonly SearchableColumn[],
): Row[] {
    const needle = term.trim().toLowerCase();
    if (needle === '') return rows;
    return rows.filter((row) =>
        columns.some((column) => {
            const shown = cellText(row, column);
            return shown?.toLowerCase().includes(needle) ?? false;
        }),
    );
}

function cellText(row: unknown, column: SearchableColumn): string | undefined {
    let value: unknown;
    if (typeof column.field === 'function') {
        value = (column.field as (row: unknown) => unknown)(row);
    } else if (typeof column.field === 'string') {
        value = (row as Record<string, unknown>)[column.field];
    }
    if (typeof column.format === 'function') {
        value = (column.format as (value: unknown, row: unknown) => unknown)(
            value,
            row,
        );
    }
    if (
        typeof value === 'string' ||
        typeof value === 'number' ||
        typeof value === 'boolean'
    ) {
        return String(value);
    }
    return undefined;
}
