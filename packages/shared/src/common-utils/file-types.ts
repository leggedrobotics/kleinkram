import { FileType } from './enum';

type StoredFileType = Exclude<FileType, FileType.ALL>;

/**
 * The extensions of each file type, the first one being the usual one. Upload
 * checks, file name rules and the type of a new file all derive from this.
 * The CLI mirrors the list in `cli/kleinkram/naming.py`.
 */
export const FILE_TYPE_EXTENSIONS: Readonly<
    Record<StoredFileType, readonly string[]>
> = {
    [FileType.BAG]: ['.bag'],
    [FileType.MCAP]: ['.mcap'],
    [FileType.YAML]: ['.yaml', '.yml'],
    [FileType.SVO2]: ['.svo2'],
    [FileType.TUM]: ['.tum'],
    [FileType.DB3]: ['.db3'],
    [FileType.MD]: ['.md'],
    [FileType.CSV]: ['.csv'],
    [FileType.LOG]: ['.log'],
    [FileType.PDF]: ['.pdf'],
    [FileType.PNG]: ['.png'],
    [FileType.JPEG]: ['.jpg', '.jpeg'],
    [FileType.WEBP]: ['.webp'],
    [FileType.SVG]: ['.svg'],
    [FileType.SBP]: ['.sbp'],
};

/** Every supported extension, in the order of `FILE_TYPE_EXTENSIONS`. */
export const SUPPORTED_FILE_EXTENSIONS: readonly string[] =
    Object.values(FILE_TYPE_EXTENSIONS).flat();

/** Images, shown as they are rather than parsed. */
export const IMAGE_FILE_TYPES: readonly FileType[] = [
    FileType.PNG,
    FileType.JPEG,
    FileType.WEBP,
    FileType.SVG,
];

/**
 * The type of a file by its extension, which must be in lowercase like the
 * file name rules require; undefined if it is not supported.
 */
export const fileTypeOfFilename = (
    filename: string,
): StoredFileType | undefined => {
    for (const [type, extensions] of Object.entries(FILE_TYPE_EXTENSIONS))
        if (extensions.some((extension) => filename.endsWith(extension)))
            return type as StoredFileType;
    return undefined;
};
