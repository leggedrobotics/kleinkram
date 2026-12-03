import type { TumTrajectory } from '@kleinkram/shared';
import { parseTumTrajectory } from '@kleinkram/shared';
import type { TextPreview } from './text-preview';
import { fetchTextPreview } from './text-preview';

/**
 * Bytes of a TUM file read for its preview: about 300 000 poses, an hour at
 * 100 Hz. The text preview's usual 2 MB would cut a trajectory off after a few
 * minutes.
 */
export const TUM_PREVIEW_MAX_BYTES = 32 * 1024 * 1024;

export interface TumPreview {
    trajectory: TumTrajectory;
    truncated: boolean;
    /** Bytes the poses were read from */
    loadedBytes: number;
}

export const parseTumPreview = (preview: TextPreview): TumPreview => {
    // a cut-off file ends in the middle of a line, which is not a broken pose
    const text = preview.truncated
        ? preview.text.slice(0, preview.text.lastIndexOf('\n') + 1)
        : preview.text;
    return {
        trajectory: parseTumTrajectory(text),
        truncated: preview.truncated,
        loadedBytes: text.length,
    };
};

export const fetchTumPreview = async (
    url: string,
): Promise<TumPreview | undefined> => {
    const preview = await fetchTextPreview(url, TUM_PREVIEW_MAX_BYTES);
    return preview ? parseTumPreview(preview) : undefined;
};
