/** Query parameters carry objects as JSON strings. */
export const parseJsonObject = (value: unknown): unknown => {
    if (typeof value === 'string') {
        try {
            return JSON.parse(value);
        } catch {
            return value;
        }
    }
    return value;
};
