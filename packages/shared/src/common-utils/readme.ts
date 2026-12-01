const README_PATTERN = /^readme\.md$/i;

/**
 * Picks the README of a mission: the file called `readme.md`, in any casing.
 * With several casings present, `README.md` wins.
 */
export const pickReadme = <T extends { filename: string }>(
    files: T[],
): T | undefined => {
    const candidates = files.filter((file) =>
        README_PATTERN.test(file.filename),
    );
    return (
        candidates.find((file) => file.filename === 'README.md') ??
        // eslint-disable-next-line unicorn/no-array-sort
        [...candidates].sort((a, b) => a.filename.localeCompare(b.filename))[0]
    );
};
