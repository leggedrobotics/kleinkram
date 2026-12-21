const parseVersion = (version: string): number[] =>
    version
        .split('.')
        .slice(0, 3)
        .map((part) => Number.parseInt(part, 10) || 0);

/**
 * Whether version `a` is newer than version `b` (both `x.y.z`; a suffix
 * such as `.dev` is ignored).
 */
export const isNewerVersion = (a: string, b: string): boolean => {
    const [pa, pb] = [parseVersion(a), parseVersion(b)];
    for (let index = 0; index < 3; index++) {
        const difference = (pa[index] ?? 0) - (pb[index] ?? 0);
        if (difference !== 0) return difference > 0;
    }
    return false;
};

/**
 * Whether the API no longer accepts a client of version `build`, given the
 * oldest version it accepts (its `kleinkram-min-client-version` header).
 */
export const isBelowMinimum = (
    build: string,
    minimum: string | undefined,
): boolean => minimum !== undefined && isNewerVersion(minimum, build);
