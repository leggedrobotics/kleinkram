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
 * The URL an <img> shows `blob` from. An SVG gets a data: URL: opened in a
 * tab of its own, a data: document has an opaque origin, while a blob: URL
 * has the app's origin and would run the SVG's scripts there. Release the
 * URL with URL.revokeObjectURL, which ignores data: URLs.
 */
export async function imageUrl(blob: Blob): Promise<string> {
    if (blob.type !== IMAGE_MIME_TYPES[FileType.SVG])
        return URL.createObjectURL(blob);
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.addEventListener('load', () => {
            resolve(reader.result as string);
        });
        reader.addEventListener('error', () => {
            reject(reader.error ?? new Error('The image could not be read'));
        });
        reader.readAsDataURL(blob);
    });
}

/**
 * Reads an image and gives it `mimeType`. Storage serves every file as an
 * opaque download, and an SVG only renders in <img> with its own type, where
 * its scripts do not run. The caller releases the returned URL, also when
 * `signal` was aborted after the read finished.
 */
export async function fetchImageUrl(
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
    return imageUrl(new Blob([bytes], { type: mimeType }));
}
