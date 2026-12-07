import type { FileWithTopicDto } from '@kleinkram/api-dto/types/file/file.dto';
import { downloadFile } from 'src/services/queries/file';

export interface DownloadProgress {
    /** Zero-based position of the file being downloaded */
    index: number;
    total: number;
    filename: string;
    /** Bytes of the current file written so far; only known when saving to a folder */
    bytesWritten?: number;
    bytesTotal?: number;
}

export interface DownloadResult {
    /** Files saved to the folder, or downloads handed to the browser */
    succeeded: number;
    failed: string[];
    cancelled: boolean;
}

type DirectoryPicker = (options?: {
    mode?: 'read' | 'readwrite';
}) => Promise<FileSystemDirectoryHandle>;

/**
 * The File System Access API exists in Chromium browsers only, and there only
 * in a secure context (HTTPS or localhost).
 */
const directoryPicker = (): DirectoryPicker | undefined =>
    (globalThis as { showDirectoryPicker?: DirectoryPicker })
        .showDirectoryPicker;

export const canSaveToFolder = (): boolean => directoryPicker() !== undefined;

/**
 * Gap between two downloads handed to the browser. Safari drops downloads
 * started in quick succession.
 */
const BROWSER_DOWNLOAD_GAP_MS = 1000;

const PROGRESS_INTERVAL_MS = 250;

export const kleinDownloadCommand = (files: FileWithTopicDto[]): string =>
    `klein download --dest=. ${files.map((file) => file.uuid).join(' ')}`;

export function clickDownloadLink(url: string, filename: string): void {
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
}

// Read through a function so that TypeScript re-reads the flag after awaits.
const isAborted = (signal: AbortSignal): boolean => signal.aborted;

const isAbort = (error: unknown): boolean =>
    error instanceof DOMException && error.name === 'AbortError';

const wait = (ms: number, signal: AbortSignal): Promise<void> =>
    new Promise((resolve) => {
        const timer = setTimeout(resolve, ms);
        signal.addEventListener('abort', () => {
            clearTimeout(timer);
            resolve();
        });
    });

/**
 * Whether the folder holds a file of that name. Any other entry of that name,
 * e.g. a directory, rejects, and the file fails without touching it.
 */
const fileExists = (
    directory: FileSystemDirectoryHandle,
    filename: string,
): Promise<boolean> =>
    directory
        .getFileHandle(filename)
        .then(() => true)
        .catch((error: unknown) => {
            if (
                error instanceof DOMException &&
                error.name === 'NotFoundError'
            ) {
                return false;
            }
            throw error;
        });

/**
 * Asks for a folder and streams the files into it one after the other.
 * Resolves to `undefined` when the user closes the folder picker.
 */
export async function saveFilesToFolder(
    files: FileWithTopicDto[],
    onProgress: (progress: DownloadProgress) => void,
    signal: AbortSignal,
): Promise<DownloadResult | undefined> {
    const pick = directoryPicker();
    if (pick === undefined) {
        throw new Error('This browser cannot save files to a folder.');
    }

    let directory: FileSystemDirectoryHandle;
    try {
        directory = await pick({ mode: 'readwrite' });
    } catch (error) {
        if (isAbort(error)) return undefined;
        throw error;
    }

    const result: DownloadResult = {
        succeeded: 0,
        failed: [],
        cancelled: false,
    };
    for (const [index, file] of files.entries()) {
        if (isAborted(signal)) break;
        const report = (bytesWritten: number): void => {
            onProgress({
                index,
                total: files.length,
                filename: file.filename,
                bytesWritten,
                bytesTotal: file.size,
            });
        };
        report(0);

        let created = false;
        try {
            // Signed links expire, so each one is requested right before its
            // file downloads rather than all of them up front.
            const url = await downloadFile(file.uuid, true, false, undefined, {
                signal,
            });
            const response = await fetch(url, { signal });
            if (!response.ok || response.body === null) {
                throw new Error(`HTTP ${String(response.status)}`);
            }
            const existed = await fileExists(directory, file.filename);
            const handle = await directory.getFileHandle(file.filename, {
                create: true,
            });
            created = !existed;
            const writable = await handle.createWritable();

            let bytesWritten = 0;
            let reportedAt = 0;
            const counter = new TransformStream<Uint8Array, Uint8Array>({
                transform(chunk, controller): void {
                    bytesWritten += chunk.byteLength;
                    const now = Date.now();
                    if (now - reportedAt >= PROGRESS_INTERVAL_MS) {
                        reportedAt = now;
                        report(bytesWritten);
                    }
                    controller.enqueue(chunk);
                },
            });
            // An aborted pipe aborts the writable, which discards what was
            // written and keeps the file as it was before.
            await response.body.pipeThrough(counter).pipeTo(writable, {
                signal,
            });
            result.succeeded++;
        } catch (error) {
            // the handle creates an empty file, which must not stay behind
            if (created) {
                await directory
                    .removeEntry(file.filename)
                    .catch((removeError: unknown) => {
                        console.warn(
                            `Could not remove ${file.filename}:`,
                            removeError,
                        );
                    });
            }
            if (isAborted(signal)) break;
            console.error(`Failed to download ${file.filename}:`, error);
            result.failed.push(file.filename);
        }
    }
    result.cancelled = signal.aborted;
    return result;
}

/**
 * Hands each file to the browser as a download of its own; the signed links
 * carry `Content-Disposition: attachment`, so the browser saves them to its
 * download folder.
 */
export async function startBrowserDownloads(
    files: FileWithTopicDto[],
    onProgress: (progress: DownloadProgress) => void,
    signal: AbortSignal,
): Promise<DownloadResult> {
    const result: DownloadResult = {
        succeeded: 0,
        failed: [],
        cancelled: false,
    };
    for (const [index, file] of files.entries()) {
        if (isAborted(signal)) break;
        onProgress({ index, total: files.length, filename: file.filename });
        try {
            const url = await downloadFile(file.uuid, true, false, undefined, {
                signal,
            });
            clickDownloadLink(url, file.filename);
            result.succeeded++;
        } catch (error) {
            if (isAborted(signal)) break;
            console.error(`Failed to download ${file.filename}:`, error);
            result.failed.push(file.filename);
        }
        if (index < files.length - 1) {
            await wait(BROWSER_DOWNLOAD_GAP_MS, signal);
        }
    }
    result.cancelled = signal.aborted;
    return result;
}
