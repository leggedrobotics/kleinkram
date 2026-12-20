import { PreviewViewers } from '@kleinkram/shared';

export const PREVIEW_VIEWER_LABELS: Record<PreviewViewers, string> = {
    [PreviewViewers.FOXGLOVE]: 'Foxglove',
    [PreviewViewers.LICHTBLICK]: 'Lichtblick',
    [PreviewViewers.BOTH]: 'Foxglove and Lichtblick',
};

/** One viewer the Preview tab can show. */
export type PreviewViewer = PreviewViewers.FOXGLOVE | PreviewViewers.LICHTBLICK;

export const isPreviewViewer = (value: unknown): value is PreviewViewer =>
    value === PreviewViewers.FOXGLOVE || value === PreviewViewers.LICHTBLICK;
