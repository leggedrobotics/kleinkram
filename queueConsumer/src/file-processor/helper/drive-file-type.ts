import { FileType, fileTypeOfFilename } from '@kleinkram/shared';
import path from 'node:path';

/**
 * Drive names follow no file name rules, so the extension may be in capitals.
 * It is lowercased, as the web uploader does, so that the type and the
 * handlers, which match lowercase extensions, see it.
 */
export const normalizeDriveFilename = (name: string): string => {
    const extension = path.extname(name);
    if (extension === '') return name;
    return name.slice(0, -extension.length) + extension.toLowerCase();
};

/** The type a Drive file is imported as; undefined if it is not supported. */
export const driveFileType = (
    name: string,
): Exclude<FileType, FileType.ALL> | undefined =>
    fileTypeOfFilename(normalizeDriveFilename(name));

/** The reason shown in the upload list for a Drive file that is skipped. */
export const unsupportedDriveFileMessage = (name: string): string => {
    const extension = path.extname(name).toLowerCase();
    return extension === ''
        ? `${name} has no file extension, so its type is unknown.`
        : `${extension} files are not supported.`;
};
