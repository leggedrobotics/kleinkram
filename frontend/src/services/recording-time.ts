import type { FileDto } from '@kleinkram/api-dto/types/file/file.dto';
import { FileState, FileType } from '@kleinkram/shared';

/** File types whose messages carry timestamps that the worker reads. */
const RECORDING_TYPES = new Set<FileType>([
    FileType.BAG,
    FileType.MCAP,
    FileType.DB3,
    FileType.TUM,
    FileType.LOG,
    FileType.SBP,
]);

export const NO_MISSION_RECORDING_REASON = 'No files with recording timestamps';

/**
 * Why a file shows no Recorded time, or `undefined` when it has one.
 */
export function missingRecordingReason(
    file: Pick<FileDto, 'type' | 'state' | 'recordingStartDate'> & {
        durationSeconds?: number | null;
    },
): string | undefined {
    if (file.recordingStartDate) return;
    if (!RECORDING_TYPES.has(file.type)) {
        return 'No recording timestamp for this file type';
    }
    if (
        file.state === FileState.UPLOADING ||
        file.state === FileState.CONVERTING
    ) {
        return 'Waiting for indexing';
    }
    if (file.type === FileType.SBP) return 'No valid GPS time in the log';
    if (file.durationSeconds !== null && file.durationSeconds !== undefined) {
        return 'No wall-clock timestamp';
    }
    return 'No message timestamps found';
}
