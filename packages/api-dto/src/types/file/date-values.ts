export const toDateOrNull = (value: unknown): Date | null => {
    if (value === null || value === undefined) return null;
    const date = value instanceof Date ? value : new Date(value as string);
    return Number.isNaN(date.getTime()) ? null : date;
};

/** Seconds from `start` to `end`, or null without both or for an end first */
export const durationSeconds = (
    start: unknown,
    end: unknown,
): number | null => {
    const startDate = toDateOrNull(start);
    const endDate = toDateOrNull(end);
    if (!startDate || !endDate) return null;

    const seconds = (endDate.getTime() - startDate.getTime()) / 1000;
    return seconds >= 0 ? seconds : null;
};
