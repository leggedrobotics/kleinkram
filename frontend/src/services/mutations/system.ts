import type {
    BackfillRecordingTimesResponseDto,
    RecalculateHashesResponseDto,
    ReextractTopicsResponseDto,
} from '@kleinkram/api-dto';
import type {
    SystemSettingsDto,
    UpdateSystemSettingsDto,
} from '@kleinkram/api-dto/types/system-settings.dto';
import { MaintenanceJob } from '@kleinkram/shared';
import axios from 'src/api/axios';

export const updateSystemSettings = async (
    changes: UpdateSystemSettingsDto,
): Promise<SystemSettingsDto> => {
    const response = await axios.put<SystemSettingsDto>(
        'system/settings',
        changes,
    );
    return response.data;
};

/** Starts a maintenance job and says what it started. */
export const runMaintenanceJob = async (
    job: MaintenanceJob,
): Promise<string> => {
    switch (job) {
        case MaintenanceJob.RESET_STORAGE_TAGS: {
            await axios.post('files/resetS3Tags');
            return 'Storage tags reset';
        }
        case MaintenanceJob.RECOMPUTE_FILE_SIZES: {
            await axios.post('files/recomputeFileSizes');
            return 'File sizes recomputed';
        }
        case MaintenanceJob.RECALCULATE_HASHES: {
            const { data } = await axios.post<RecalculateHashesResponseDto>(
                'files/maintenance/recalculate-hashes',
            );
            return `Hash calculation started for ${String(data.fileCount)} files`;
        }
        case MaintenanceJob.REEXTRACT_TOPICS: {
            const { data } = await axios.post<ReextractTopicsResponseDto>(
                'files/reextractTopics',
            );
            return `Topic extraction started for ${String(data.count)} files`;
        }
        case MaintenanceJob.BACKFILL_RECORDING_TIMES: {
            const { data } =
                await axios.post<BackfillRecordingTimesResponseDto>(
                    'files/maintenance/backfill-recording-times',
                );
            return `Recording times queued for ${String(data.fileCount)} files`;
        }
    }
};
