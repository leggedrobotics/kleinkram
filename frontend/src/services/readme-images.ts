import { fileTypeOfFilename, IMAGE_FILE_TYPES } from '@kleinkram/shared';
import {
    FILENAME_MAX_LENGTH,
    isValidFileName,
    suggestFileName,
} from '@kleinkram/validation/frontend';

const EXTENSION_BY_MIME: Record<string, string> = {
    'image/png': '.png',
    'image/jpeg': '.jpg',
    'image/webp': '.webp',
    'image/svg+xml': '.svg',
};

const pad = (value: number): string => String(value).padStart(2, '0');

/** `pasted-20261210-094512`, from the local time. */
const pastedBaseName = (now: Date): string =>
    `pasted-${String(now.getFullYear())}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;

/**
 * The file name an image pasted or dropped into a README is uploaded under:
 * its own name if that is a valid one, a cleaned-up version of it, or
 * `pasted-<date>-<time>` for clipboard images, which are all called
 * `image.png`. Numbered if the name is taken. Undefined for anything that
 * is not a supported image, or if no valid name can be made from it.
 */
export function readmeImageName(
    file: File,
    taken: ReadonlySet<string>,
    pasted: boolean,
    now = new Date(),
): string | undefined {
    const ownType = fileTypeOfFilename(file.name.toLowerCase());
    const extension =
        ownType && IMAGE_FILE_TYPES.includes(ownType)
            ? file.name.slice(file.name.lastIndexOf('.')).toLowerCase()
            : EXTENSION_BY_MIME[file.type];
    if (!extension) return undefined;

    let name: string | undefined;
    if (!pasted) {
        const own = `${file.name.slice(0, file.name.lastIndexOf('.'))}${extension}`;
        name = isValidFileName(own) ? own : suggestFileName(own);
    }
    name ??= `${pastedBaseName(now)}${extension}`;

    // The text refers to the image by this name before it is uploaded, so it
    // must be a valid name as it stands: the number shortens a long stem.
    const base = name.slice(0, -extension.length);
    let candidate = name;
    for (let index = 2; taken.has(candidate); index++) {
        const suffix = `-${String(index)}`;
        candidate = `${base.slice(0, FILENAME_MAX_LENGTH - suffix.length)}${suffix}${extension}`;
    }
    return isValidFileName(candidate) ? candidate : undefined;
}
