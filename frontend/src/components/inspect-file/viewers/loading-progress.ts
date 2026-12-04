/** What a viewer shows while the first messages of its topic load. */
export interface LoadingProgress {
    /** E.g. "Reading file · 2.2 MB of 5.8 MB" */
    label: string;
    /** Share of the file downloaded, null when unknown. */
    fraction: number | null;
}
