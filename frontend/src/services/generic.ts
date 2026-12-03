import {
    AccessGroupRights,
    ActionFailureOrigin,
    ActionSeverity,
    ActionState,
    DataType,
    FileState,
    QueueState,
} from '@kleinkram/shared';
import { downloadFile } from 'src/services/queries/file';

import type { FileWithTopicDto } from '@kleinkram/api-dto/types/file/file.dto';

export const icon = (type: DataType) => {
    switch (type) {
        case DataType.BOOLEAN: {
            return 'sym_o_check_box';
        }
        case DataType.NUMBER: {
            return 'sym_o_looks_one';
        }
        case DataType.STRING: {
            return 'sym_o_text_fields';
        }
        case DataType.DATE: {
            return 'sym_o_event';
        }
        case DataType.LOCATION: {
            return 'sym_o_location_on';
        }
        case DataType.LINK: {
            return 'sym_o_link';
        }
        case DataType.ANY: {
            return 'sym_o_help';
        }
    }
};

export const accessGroupRightsMap = {
    [AccessGroupRights.READ]: 'Read',
    [AccessGroupRights.CREATE]: 'Create',
    [AccessGroupRights.WRITE]: 'Write',
    [AccessGroupRights.DELETE]: 'Delete',
    [AccessGroupRights._ADMIN]: 'Admin',
};

export function getAccessRightDescription(
    value: AccessGroupRights | undefined,
): string {
    if (value === undefined || value === AccessGroupRights._ADMIN) {
        return 'Unknown';
    }
    return accessGroupRightsMap[value];
}

export function getColor(state: QueueState) {
    switch (state) {
        case QueueState.COMPLETED: {
            return 'green';
        }
        case QueueState.ERROR:
        case QueueState.CANCELED: {
            return 'red';
        }
        case QueueState.AWAITING_PROCESSING: {
            return 'yellow';
        }
        case QueueState.CONVERTING_AND_EXTRACTING_TOPICS:
        case QueueState.UPLOADING:
        case QueueState.DOWNLOADING:
        case QueueState.PROCESSING: {
            return 'blue';
        }
        case QueueState.AWAITING_UPLOAD: {
            return 'purple';
        }
        case QueueState.CORRUPTED:
        case QueueState.UNSUPPORTED_FILE_TYPE:
        case QueueState.FILE_ALREADY_EXISTS: {
            return 'orange';
        }

        default: {
            return 'grey';
        } // Default color for unknown states
    }
}

export function getSimpleFileStateName(state: QueueState) {
    switch (state) {
        case QueueState.COMPLETED: {
            return 'Completed';
        }
        case QueueState.ERROR: {
            return 'Error';
        }
        case QueueState.CANCELED: {
            return 'Canceled';
        }
        case QueueState.AWAITING_PROCESSING: {
            return 'Awaiting Processing';
        }
        case QueueState.CONVERTING_AND_EXTRACTING_TOPICS:
        case QueueState.UPLOADING:
        case QueueState.DOWNLOADING:
        case QueueState.PROCESSING: {
            return 'Processing';
        }
        case QueueState.AWAITING_UPLOAD: {
            return 'Awaiting Upload';
        }
        case QueueState.CORRUPTED: {
            return 'Corrupted';
        }
        case QueueState.UNSUPPORTED_FILE_TYPE:
        case QueueState.FILE_ALREADY_EXISTS: {
            return 'Skipped';
        }
        default: {
            return 'Unknown';
        } // Default color for unknown states
    }
}

export function getDetailedFileState(state: QueueState) {
    switch (state) {
        case QueueState.COMPLETED: {
            return 'File has been processed and is ready for download';
        }
        case QueueState.ERROR: {
            return 'An error occurred during processing';
        }
        case QueueState.CANCELED: {
            return 'File upload was canceled';
        }
        case QueueState.AWAITING_PROCESSING: {
            return 'File is awaiting processing';
        }
        case QueueState.CONVERTING_AND_EXTRACTING_TOPICS: {
            return 'File is being converted and topics are being extracted';
        }
        case QueueState.UPLOADING: {
            return 'File is being uploaded';
        }
        case QueueState.PROCESSING: {
            return 'File is being processed';
        }
        case QueueState.AWAITING_UPLOAD: {
            return 'File is awaiting upload';
        }
        case QueueState.CORRUPTED: {
            return 'File is corrupted';
        }
        case QueueState.DOWNLOADING: {
            return 'File is being downloaded';
        }
        case QueueState.UNSUPPORTED_FILE_TYPE: {
            return 'File has an unsupported file type';
        }
        case QueueState.FILE_ALREADY_EXISTS: {
            return 'A File with the same name already exists';
        }
        default: {
            return 'Unknown';
        } // Default color for unknown states
    }
}

export async function _downloadFile(
    fileUUID: string,
    filename: string,
    versionUuid?: string,
) {
    const response = await downloadFile(fileUUID, true, false, versionUuid);
    const a = document.createElement('a');
    a.href = response;
    a.download = filename;
    document.body.append(a);
    a.click();
    a.remove();
}

export async function _downloadFiles(files: FileWithTopicDto[]) {
    const downloadPromises = files.map(async (file) => {
        try {
            const url = await downloadFile(file.uuid, true);
            return { url, filename: file.filename };
        } catch {
            return { url: '', filename: file.filename };
        }
    });
    const downloadURLs = await Promise.all(downloadPromises);
    await downloadFiles(downloadURLs);
}

async function downloadFiles(files: { url: string; filename: string }[]) {
    // Ensure that the File System Access API is supported
    // @ts-expect-error
    if (!globalThis.showDirectoryPicker) {
        throw new Error(
            'File System Access API is not supported in this browser.',
        );
    }

    try {
        // Open a directory picker so the user can select where to save the files
        // @ts-expect-error
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call
        const directoryHandle = await globalThis.showDirectoryPicker();

        for (const { url, filename } of files) {
            // Fetch the file using streaming
            const response = await fetch(url);

            if (!response.ok) {
                console.error(`Failed to fetch ${url}`);
                continue;
            }

            // Create a file handle and writable stream for the file
            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access
            const fileHandle = await directoryHandle.getFileHandle(filename, {
                create: true,
            });
            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access
            const writableStream = await fileHandle.createWritable();

            // Create a reader for the response body stream
            const reader = response.body?.getReader();

            // Function to pump the stream chunks to the file
            async function streamToFileSystem() {
                let done: boolean;
                let value: Uint8Array;

                // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
                while (true) {
                    if (reader === undefined) break;

                    // Read the next chunk from the stream
                    const { done: streamDone, value: chunk } =
                        await reader.read();
                    done = streamDone;
                    if (chunk === undefined) break;
                    value = chunk;
                    if (done) break;

                    // Write the current chunk to the file
                    // eslint-disable-next-line @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access
                    await writableStream.write(value);
                }
            }

            // Stream the file contents
            await streamToFileSystem();

            // Close the writable stream once done
            // eslint-disable-next-line @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access
            await writableStream.close();

            // eslint-disable-next-line no-console
            console.log(`Successfully saved ${filename}`);
        }
    } catch (error) {
        console.error('Error during file download:', error);
    }
}

/**
 * How an action should read at a glance: the colour of its badge and the words
 * on it.
 *
 * State alone is no longer enough. A run that finished and reported warnings is
 * `DONE` but must not be green, and a failure we caused should not look like
 * one the user caused, so the verdict and the blame are folded in here rather
 * than at every call site.
 *
 * @param state the lifecycle state of the action
 * @param severity the verdict of the run, defaulting to OK for actions
 * recorded before severity existed
 * @param options extra context used only for the label
 */
export function getActionBadge(
    state: ActionState,
    severity: ActionSeverity = ActionSeverity.OK,
    options: {
        diagnosticCount?: number;
        failureOrigin?: ActionFailureOrigin | undefined;
    } = {},
): { color: string; label: string } {
    // A finished run is described by its verdict, not by the fact that it
    // finished. An action that reported a fatal finding and still exited 0 is
    // `DONE` with severity `ERROR`, and showing that as a green success is the
    // exact thing this feature exists to prevent - so every non-OK verdict is
    // handled here, not just `WARNING`.
    if (state === ActionState.DONE && severity !== ActionSeverity.OK) {
        const isError = severity === ActionSeverity.ERROR;
        const count = options.diagnosticCount ?? 0;
        // `diagnosticCount` counts every diagnostic, including `INFO` notes
        // that did not raise the verdict, so it cannot be called a count of
        // warnings. The colour carries the severity; the number is findings.
        const detail =
            count > 0
                ? `${count.toString()} ${count === 1 ? 'finding' : 'findings'}`
                : isError
                  ? 'errors'
                  : 'warnings';

        return {
            color: isError ? 'red' : 'amber-8',
            label: `DONE · ${detail}`,
        };
    }

    if (
        state === ActionState.FAILED &&
        options.failureOrigin === ActionFailureOrigin.SYSTEM
    ) {
        return { color: 'red', label: 'FAILED · system' };
    }

    return { color: getActionColor(state), label: state };
}

export function getActionColor(state: ActionState) {
    switch (state) {
        case ActionState.DONE: {
            return 'green';
        }
        case ActionState.FAILED: {
            return 'red';
        }
        case ActionState.PENDING: {
            return 'orange';
        }
        case ActionState.STARTING: {
            return 'blue-4';
        }
        case ActionState.PROCESSING: {
            return 'blue';
        }
        case ActionState.UNPROCESSABLE: {
            return 'purple';
        }
        case ActionState.STOPPING: {
            return 'light-green';
        }
        default: {
            return 'grey';
        } // Default color for unknown states
    }
}

export function getTooltip(
    state: FileState | undefined,
    stateComment?: string | null,
) {
    if (state === undefined) {
        return 'Unknown';
    }

    let baseText = '';
    switch (state) {
        case FileState.OK: {
            baseText = 'File is OK';
            break;
        }
        case FileState.ERROR: {
            baseText = 'File has an error';
            break;
        }
        case FileState.UPLOADING: {
            baseText = 'File is uploading';
            break;
        }
        case FileState.CORRUPTED: {
            baseText = 'File is corrupted';
            break;
        }
        case FileState.LOST: {
            baseText = 'File cannot be found in storage';
            break;
        }
        case FileState.FOUND: {
            baseText = 'File was recovered';
            break;
        }
        case FileState.CONVERSION_ERROR: {
            baseText = 'File conversion failed';
            break;
        }
        default: {
            baseText = 'Unknown';
        }
    }

    if (stateComment) {
        return `${baseText}: ${stateComment}`;
    }
    return baseText;
}

export function getIcon(state: FileState) {
    switch (state) {
        case FileState.OK: {
            return 'sym_o_check_circle';
        }
        case FileState.ERROR: {
            return 'sym_o_error';
        }
        case FileState.UPLOADING: {
            return 'sym_o_arrow_upload_progress';
        }
        case FileState.CORRUPTED: {
            return 'sym_o_sentiment_very_dissatisfied';
        }
        case FileState.LOST: {
            return 'sym_o_pulse_alert';
        }
        case FileState.FOUND: {
            return 'sym_o_helicopter';
        }
        case FileState.CONVERSION_ERROR: {
            return 'sym_o_conversion_path_off';
        }
    }
}

export function getColorFileState(state: FileState) {
    switch (state) {
        case FileState.OK: {
            return 'positive';
        }
        case FileState.ERROR: {
            return 'negative';
        }
        case FileState.UPLOADING: {
            return 'warning';
        }
        case FileState.CORRUPTED: {
            return 'negative';
        }
        case FileState.LOST: {
            return 'negative';
        }
        case FileState.FOUND: {
            return 'positive';
        }
        case FileState.CONVERSION_ERROR: {
            return 'negative';
        }
    }
}

/**
 * Carbon "soft tag" colours: a light tint with dark text of the same hue,
 * every pair at least 4.5:1 contrast.
 */
const categoryTagPalette: { backgroundColor: string; color: string }[] = [
    { backgroundColor: '#FFD7D9', color: '#A2191F' }, // red
    { backgroundColor: '#FFD6E8', color: '#9F1853' }, // magenta
    { backgroundColor: '#E8DAFF', color: '#6929C4' }, // purple
    { backgroundColor: '#D0E2FF', color: '#0043CE' }, // blue
    { backgroundColor: '#BAE6FF', color: '#00539A' }, // cyan
    { backgroundColor: '#9EF0F0', color: '#005D5D' }, // teal
    { backgroundColor: '#A7F0BA', color: '#0E6027' }, // green
    { backgroundColor: '#E0E0E0', color: '#161616' }, // gray
    { backgroundColor: '#DDE1E6', color: '#121619' }, // cool gray
    { backgroundColor: '#E5E0DF', color: '#171414' }, // warm gray
];

/** The colours of a category's tag, always the same for one category */
export function categoryTagStyle(uuid: string): {
    backgroundColor: string;
    color: string;
} {
    // eslint-disable-next-line @typescript-eslint/no-misused-spread
    const hash = [...uuid].reduce(
        (accumulator, char) => accumulator + (char.codePointAt(0) ?? 0),
        0,
    );
    return (
        categoryTagPalette[hash % categoryTagPalette.length] ?? {
            backgroundColor: '#E0E0E0',
            color: '#161616',
        }
    );
}

/** Soft tag colours of a queue state: waiting, running, done, failed */
export function queueStateTagStyle(state: QueueState): {
    backgroundColor: string;
    color: string;
} {
    switch (state) {
        case QueueState.AWAITING_UPLOAD:
        case QueueState.AWAITING_PROCESSING: {
            return { backgroundColor: '#FCF4D6', color: '#684E00' };
        }
        case QueueState.PROCESSING:
        case QueueState.DOWNLOADING:
        case QueueState.CONVERTING_AND_EXTRACTING_TOPICS:
        case QueueState.UPLOADING: {
            return { backgroundColor: '#D0E2FF', color: '#0043CE' };
        }
        case QueueState.COMPLETED: {
            return { backgroundColor: '#A7F0BA', color: '#0E6027' };
        }
        case QueueState.CANCELED: {
            return { backgroundColor: '#E0E0E0', color: '#161616' };
        }
        default: {
            return { backgroundColor: '#FFD7D9', color: '#A2191F' };
        }
    }
}
