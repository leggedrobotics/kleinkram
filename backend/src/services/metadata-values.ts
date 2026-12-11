import { MetadataEntity } from '@kleinkram/backend-common/entities/metadata/metadata.entity';
import { DataType, safeLinkUrl } from '@kleinkram/shared';

/** The value columns of a metadata row, as set from a client value. */
export type MetadataValueColumns = Pick<
    MetadataEntity,
    | 'value_string'
    | 'value_number'
    | 'value_boolean'
    | 'value_date'
    | 'value_location'
>;

export type ParsedMetadataValue =
    | { ok: true; columns: Partial<MetadataValueColumns> }
    | { ok: false; error: string };

const fail = (name: string, expectation: string): ParsedMetadataValue => ({
    ok: false,
    error: `Metadata "${name}" must be ${expectation}`,
});

// `Number`, not `parseInt`: the column is a double, so 1.5 stays 1.5, and
// `abc` must be rejected instead of stored as NaN
const parseNumber = (name: string, value: unknown): ParsedMetadataValue => {
    const text = typeof value === 'string' ? value.trim() : undefined;
    const number = typeof value === 'number' ? value : Number(text ?? NaN);
    if (text === '' || !Number.isFinite(number)) return fail(name, 'a number');
    // eslint-disable-next-line @typescript-eslint/naming-convention
    return { ok: true, columns: { value_number: number } };
};

const parseBoolean = (name: string, value: unknown): ParsedMetadataValue => {
    const lower =
        typeof value === 'string' ? value.trim().toLowerCase() : undefined;
    const bool =
        typeof value === 'boolean'
            ? value
            : lower === 'true' || (lower === 'false' ? false : undefined);
    if (bool === undefined) return fail(name, 'true or false');
    // eslint-disable-next-line @typescript-eslint/naming-convention
    return { ok: true, columns: { value_boolean: bool } };
};

/**
 * ISO 8601 date, optionally with a time and a zone: `2024-05-13`,
 * `2024-05-13T10:30`, `2024-05-13T10:30:00.000Z`, `2024-05-13T10:30+02:00`.
 * A space may separate date and time (RFC 3339): older CLI versions send
 * YAML timestamps as `str(datetime)`, e.g. `2024-05-13 10:30:00+00:00`.
 */
const ISO_DATE =
    /^(\d{4})-(\d{2})-(\d{2})(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;

/**
 * The calendar date of a DATE metadata value as `YYYY-MM-DD`, or undefined if
 * it is no date. A value with a time keeps the date as written: the time and
 * the zone are what older clients added to a date, not part of it.
 */
export const toCalendarDate = (value: unknown): string | undefined => {
    const text = typeof value === 'string' ? value.trim() : '';
    // rules out formats `new Date` would also read, like `05/13/2024`
    const match = ISO_DATE.exec(text);
    if (!match) return undefined;

    // `Date.UTC` rolls `2024-02-30` over into March: the calendar date must
    // come back unchanged
    const [year, month, day] = [match[1], match[2], match[3]].map(Number);
    const calendar = new Date(Date.UTC(year, month - 1, day));
    if (
        Number.isNaN(new Date(text).getTime()) ||
        calendar.getUTCFullYear() !== year ||
        calendar.getUTCMonth() !== month - 1 ||
        calendar.getUTCDate() !== day
    ) {
        return undefined;
    }
    return `${match[1]}-${match[2]}-${match[3]}`;
};

const parseDate = (name: string, value: unknown): ParsedMetadataValue => {
    const date = toCalendarDate(value);
    if (date === undefined) return fail(name, 'a date like 2024-05-13');
    // eslint-disable-next-line @typescript-eslint/naming-convention
    return { ok: true, columns: { value_date: date } };
};

/**
 * Whether a client value means "not set": nothing, or text that is empty or
 * only whitespace. Such a value is not stored and does not satisfy a
 * required metadata type. `false` and `0` are values.
 */
export const isEmptyMetadataValue = (value: unknown): boolean =>
    value === undefined ||
    value === null ||
    (typeof value === 'string' && value.trim() === '');

/**
 * Converts a client value (JSON from the UI, the CLI or a metadata file) to
 * the column of its metadata type, or explains what the value should look
 * like. Values Postgres can't store (e.g. `abc` for a NUMBER or `13.05.2024`
 * for a DATE) must be rejected here, before anything is written.
 */
export const parseMetadataValue = (
    name: string,
    datatype: DataType,
    value: unknown,
): ParsedMetadataValue => {
    switch (datatype) {
        case DataType.NUMBER: {
            return parseNumber(name, value);
        }
        case DataType.BOOLEAN: {
            return parseBoolean(name, value);
        }
        case DataType.DATE: {
            return parseDate(name, value);
        }
        case DataType.STRING: {
            if (typeof value !== 'string') return fail(name, 'text');
            // eslint-disable-next-line @typescript-eslint/naming-convention
            return { ok: true, columns: { value_string: value } };
        }
        case DataType.LINK: {
            // the frontend opens links on click: a `javascript:` URL would
            // run in the viewer's session
            if (typeof value !== 'string' || safeLinkUrl(value) === undefined) {
                return fail(name, 'an absolute http:// or https:// URL');
            }
            // eslint-disable-next-line @typescript-eslint/naming-convention
            return { ok: true, columns: { value_string: value } };
        }
        case DataType.LOCATION: {
            if (typeof value !== 'string') return fail(name, 'text');
            // eslint-disable-next-line @typescript-eslint/naming-convention
            return { ok: true, columns: { value_location: value } };
        }
        default: {
            return {
                ok: false,
                error: `Metadata "${name}" has a type that can't hold values`,
            };
        }
    }
};

/**
 * The value a metadata row holds, whichever column it is in; null for an
 * empty row.
 */
export const storedMetadataValue = (
    columns: Partial<MetadataValueColumns>,
): string | number | boolean | null =>
    columns.value_string ??
    columns.value_number ??
    columns.value_boolean ??
    columns.value_date ??
    columns.value_location ??
    null;
