const pad2 = (value: number): string => String(value).padStart(2, '0');

export function formatDate(date: Date, accurate = false) {
    const year = date.getFullYear().toString();
    const month = String(date.getMonth() + 1).padStart(2, '0'); // getMonth() is zero-based
    const day = String(date.getDate()).padStart(2, '0');
    const hours = String(date.getHours()).padStart(2, '0');
    const minutes = String(date.getMinutes()).padStart(2, '0');
    if (accurate) {
        const seconds = String(date.getSeconds()).padStart(2, '0');
        const milliseconds = String(date.getMilliseconds()).padStart(3, '0');
        return `${day}.${month}.${year} ${hours}:${minutes}:${seconds}.${milliseconds}`;
    }
    return `${day}.${month}.${year} ${hours}:${minutes}`;
}

export function parseDate(date: string) {
    const [dayMonthYear, time] = date.split(' ');
    if (dayMonthYear === undefined || time === undefined)
        throw new Error('Invalid date format');
    const [day, month, year] = dayMonthYear.split('.');
    const [hours, minutes] = time.split(':');
    // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
    return new Date(`${year}-${month}-${day}T${hours}:${minutes}`);
}

export function formatDuration(seconds: number): string {
    // Handle edge cases: NaN, Infinity, or negative values
    if (!Number.isFinite(seconds) || seconds < 0) {
        seconds = 0;
    }

    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const secs = Math.floor(seconds % 60);

    // the smaller unit is padded so that durations line up in a column
    if (hours > 0) {
        return `${hours.toString()}h ${pad2(minutes)}m`;
    }
    if (minutes > 0) {
        return `${minutes.toString()}m ${pad2(secs)}s`;
    }
    return `${secs.toString()}s`;
}

export function isExpired(date: Date | string | null | undefined): boolean {
    if (!date) {
        return false;
    }
    return new Date(date) < new Date();
}

/** A date as the API returns it; axios turns ISO strings into `Date`s. */
export type DateInput = Date | string | null | undefined;

/** The instant of `value`, or `undefined` when it is unknown or invalid. */
export function toValidDate(value: DateInput): Date | undefined {
    if (value === null || value === undefined || value === '') return;
    const date = value instanceof Date ? value : new Date(value);
    return Number.isNaN(date.getTime()) ? undefined : date;
}

/** `dd.mm.yyyy` in local time */
export function formatDay(date: Date): string {
    return `${pad2(date.getDate())}.${pad2(date.getMonth() + 1)}.${date.getFullYear().toString()}`;
}

/** `HH:mm` in local time */
export function formatTime(date: Date): string {
    return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export function isSameLocalDay(a: Date, b: Date): boolean {
    return (
        a.getFullYear() === b.getFullYear() &&
        a.getMonth() === b.getMonth() &&
        a.getDate() === b.getDate()
    );
}

// the offset check keeps the repeated hour of a DST fall-back night apart
const isSameLocalMinute = (a: Date, b: Date): boolean =>
    isSameLocalDay(a, b) &&
    a.getHours() === b.getHours() &&
    a.getMinutes() === b.getMinutes() &&
    a.getTimezoneOffset() === b.getTimezoneOffset();

/** ISO 8601 in UTC to the second, e.g. `2024-03-14T08:12:04Z` */
export function formatUtcIso(date: Date): string {
    return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** The viewer's offset from UTC at `date`, e.g. `UTC+1` or `UTC+5:30` */
export function formatUtcOffset(date: Date): string {
    const offsetMinutes = -date.getTimezoneOffset();
    if (offsetMinutes === 0) return 'UTC';
    const sign = offsetMinutes > 0 ? '+' : '-';
    const hours = Math.floor(Math.abs(offsetMinutes) / 60);
    const minutes = Math.abs(offsetMinutes) % 60;
    return `UTC${sign}${hours.toString()}${minutes ? `:${pad2(minutes)}` : ''}`;
}

/**
 * The abbreviation of the viewer's time zone at `date` (`CET`, `CEST`), or
 * `undefined` where the browser only knows it as an offset (`GMT+1`).
 */
function zoneAbbreviation(date: Date): string | undefined {
    const name = new Intl.DateTimeFormat('en-GB', { timeZoneName: 'short' })
        .formatToParts(date)
        .find((part) => part.type === 'timeZoneName')?.value;
    if (!name || /^(?:GMT|UTC)(?:[+-]|$)/.test(name)) return;
    return name;
}

/** `CET (UTC+1)`, or only the offset where the zone has no abbreviation */
export function formatZone(date: Date): string {
    const offset = formatUtcOffset(date);
    const abbreviation = zoneAbbreviation(date);
    return abbreviation ? `${abbreviation} (${offset})` : offset;
}

/**
 * `14.03.2024 09:12:04 CET`, the local time to the second with its zone, or
 * with `withOffset` `14.03.2024 09:12:04 CET (UTC+1)`
 */
export function formatLocalWithZone(date: Date, withOffset = false): string {
    const zone = withOffset
        ? formatZone(date)
        : (zoneAbbreviation(date) ?? formatUtcOffset(date));
    return `${formatDate(date)}:${pad2(date.getSeconds())} ${zone}`;
}

/**
 * A recorded time span as table cells and headers show it:
 *
 * - `14.03.2024 09:12` for an instant, or a span within one minute
 * - `14.03.2024 09:12–10:45` within one local day
 * - `02.07.2023 – 04.07.2023` over several days, or with `withTimes`
 *   `02.07.2023 09:12 – 04.07.2023 17:40`
 */
export function formatRecordedRange(
    start: Date,
    end: Date | undefined,
    withTimes = false,
): string {
    if (!end || isSameLocalMinute(start, end)) return formatDate(start);
    if (isSameLocalDay(start, end)) {
        return `${formatDate(start)}–${formatTime(end)}`;
    }
    return withTimes
        ? `${formatDate(start)} – ${formatDate(end)}`
        : `${formatDay(start)} – ${formatDay(end)}`;
}

/**
 * The calendar day (`YYYY-MM-DD`) of a DATE metadata value. The API sends
 * the day as text; values stored as midnight UTC arrive as ISO timestamps,
 * whose UTC day is the one that was entered.
 */
export function toCalendarDate(value: unknown): string | undefined {
    if (typeof value === 'string') {
        return /^(\d{4}-\d{2}-\d{2})(?:$|[T ])/.exec(value)?.[1];
    }
    if (value instanceof Date && !Number.isNaN(value.getTime())) {
        return `${value.getUTCFullYear().toString()}-${pad2(value.getUTCMonth() + 1)}-${pad2(value.getUTCDate())}`;
    }
    return undefined;
}

/** `2023-02-12` as `12.02.2023`, from the text alone so no zone can shift it */
export function formatCalendarDate(calendarDate: string): string {
    const [year, month, day] = calendarDate.split('-');
    return `${day ?? ''}.${month ?? ''}.${year ?? ''}`;
}

/**
 * The local day `dd.mm.yyyy` of a date filter as an instant: its first
 * millisecond, or with `endOfDay` its last. A time after the day is ignored,
 * as the filter picks whole days. Empty or malformed text is no bound.
 */
export function parseFilterDay(
    value: string | undefined,
    endOfDay = false,
): Date | undefined {
    const match = /^(\d{1,2})\.(\d{1,2})\.(\d{4})/.exec(value?.trim() ?? '');
    if (!match) return;
    const [, day, month, year] = match.map(Number);
    if (day === undefined || month === undefined || year === undefined) return;
    const date = endOfDay
        ? new Date(year, month - 1, day, 23, 59, 59, 999)
        : new Date(year, month - 1, day, 0, 0, 0, 0);
    // `Date` rolls an impossible day such as 31.02. over into the next month
    const isSameDay =
        date.getFullYear() === year &&
        date.getMonth() === month - 1 &&
        date.getDate() === day;
    return isSameDay ? date : undefined;
}
