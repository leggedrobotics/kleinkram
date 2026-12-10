import { FileType } from '@kleinkram/shared';

const IMAGE_MIME_TYPES: Partial<Record<FileType, string>> = {
    [FileType.PNG]: 'image/png',
    [FileType.JPEG]: 'image/jpeg',
    [FileType.WEBP]: 'image/webp',
    [FileType.SVG]: 'image/svg+xml',
};

export const imageMimeType = (type: FileType): string =>
    IMAGE_MIME_TYPES[type] ?? '';

/**
 * Reads an image and gives it `mimeType`. Storage serves every file as an
 * opaque download, and an SVG only renders in <img> with its own type, where
 * its scripts do not run. The caller revokes the returned object URL, also
 * when `signal` was aborted after the read finished.
 */
export async function fetchImageObjectUrl(
    url: string,
    mimeType: string,
    signal?: AbortSignal,
): Promise<string> {
    const response = await fetch(url, signal ? { signal } : {});
    if (!response.ok)
        throw new Error(
            `The image could not be read (${String(response.status)})`,
        );
    const bytes = await response.arrayBuffer();
    return URL.createObjectURL(new Blob([bytes], { type: mimeType }));
}
