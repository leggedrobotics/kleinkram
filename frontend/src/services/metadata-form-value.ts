import { DataType } from '@kleinkram/shared';
import { toCalendarDate } from 'src/services/date-formating';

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
        // the date field takes `YYYY-MM-DD`, which the API sends
        return toCalendarDate(value) ?? String(value);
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
