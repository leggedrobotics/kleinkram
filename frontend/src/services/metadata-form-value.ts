import { DataType } from '@kleinkram/shared';

const pad = (value: number): string => String(value).padStart(2, '0');

/**
 * A DATE value as the date field takes it: `YYYY-MM-DD`.
 *
 * The server stores `2024-05-13` as midnight UTC, and the axios client turns
 * the returned ISO string into a `Date`. The UTC parts give back the day
 * that was entered; the local parts (or `toISOString` on a local date) would
 * shift it by a day west of UTC.
 */
export const toDateFieldValue = (value: Date | string): string => {
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    return `${date.getUTCFullYear().toString()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
};

/**
 * A metadata value of a mission as the text the metadata form edits.
 * BOOLEAN values stay true/false, as the form's True/False choice uses them.
 */
export const toMetadataFormValue = (
    datatype: DataType,
    value: string | Date | number | boolean | null | undefined,
): string => {
    if (datatype === DataType.BOOLEAN) return value as unknown as string;
    if (value === undefined || value === null || value === '') return '';
    if (
        datatype === DataType.DATE &&
        (value instanceof Date || typeof value === 'string')
    ) {
        return toDateFieldValue(value);
    }
    // the axios client also turns text that looks like an ISO date into a
    // `Date`: keep it as ISO text instead of `Mon May 13 2024 …`. Text like
    // `2024-13-01T00:00:00Z` becomes an invalid `Date`, and `toISOString`
    // would throw on it
    if (value instanceof Date && !Number.isNaN(value.getTime())) {
        return value.toISOString();
    }
    return String(value);
};
