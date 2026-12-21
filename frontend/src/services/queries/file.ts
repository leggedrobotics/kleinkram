import type { FileExistsResponseDto } from '@kleinkram/api-dto/types/file/access.dto';
import type { DownloadLinkDto } from '@kleinkram/api-dto/types/file/download-link.dto';
import type { DownloadResponseDto } from '@kleinkram/api-dto/types/file/download-response.dto';
import type { FileEventsDto } from '@kleinkram/api-dto/types/file/file-event.dto';
import type { FileWithTopicDto } from '@kleinkram/api-dto/types/file/file.dto';
import type { FilesDto } from '@kleinkram/api-dto/types/file/files.dto';
import type {
    FoxgloveLinkResponseDto,
    FoxgloveLinksDto,
    FoxgloveLinksResponseDto,
} from '@kleinkram/api-dto/types/file/foxglove-link-response.dto';
import type { IsUploadingDto } from '@kleinkram/api-dto/types/file/is-uploading.dto';
import type { McapAttachmentsDto } from '@kleinkram/api-dto/types/file/mcap-attachment.dto';
import type { ExistingFilenamesResponseDto } from '@kleinkram/api-dto/types/file/transfer-files.dto';
import type { StorageInsightsDto } from '@kleinkram/api-dto/types/storage-insights.dto';
import type { StorageOverviewDto } from '@kleinkram/api-dto/types/storage-overview.dto';
import type { StorageUploadersDto } from '@kleinkram/api-dto/types/storage-uploaders.dto';
import {
    DateField,
    FileState,
    FileType,
    HealthStatus,
    MAX_FOXGLOVE_LINK_BATCH_SIZE,
} from '@kleinkram/shared';
import { AxiosResponse } from 'axios';
import axios from 'src/api/axios';

export interface FilteredFilesConfig {
    filename?: string | undefined;
    projectUUID?: string | undefined;
    missionUUID?: string | undefined;
    startDate?: Date | undefined;
    endDate?: Date | undefined;
    /** The time `startDate` and `endDate` apply to, recorded by default */
    dateField?: DateField | undefined;
    topics?: string[] | undefined;
    messageDatatypes?: string[] | undefined;
    categories?: string[] | undefined;
    matchAllTopics?: boolean | undefined;
    fileTypes?: FileType[] | undefined;
    metadataByTypeUuid?: Record<string, unknown> | undefined;
    take?: number | undefined;
    skip?: number | undefined;
    sort?: string | undefined;
    desc?: boolean | undefined;
    health?: HealthStatus | undefined;
    includeStates?: FileState[] | undefined;
    excludeStates?: FileState[] | undefined;
}

export const fetchFilteredFiles = async (
    config: FilteredFilesConfig,
    // eslint-disable-next-line complexity
): Promise<FilesDto> => {
    const {
        filename,
        projectUUID,
        missionUUID,
        startDate,
        endDate,
        dateField,
        topics,
        messageDatatypes,
        categories,
        matchAllTopics,
        fileTypes,
        metadataByTypeUuid,
        take,
        skip,
        sort,
        desc,
        health,
        includeStates,
        excludeStates,
    } = config;
    try {
        const parameters: Record<string, string> = {};
        if (filename) parameters.fileName = filename;
        if (projectUUID) parameters.projectUUID = projectUUID;
        if (missionUUID) parameters.missionUUID = missionUUID;
        if (startDate) parameters.startDate = startDate.toISOString();
        if (endDate) parameters.endDate = endDate.toISOString();
        if (dateField && (startDate ?? endDate)) {
            parameters.dateField = dateField;
        }
        if (topics && topics.length > 0) parameters.topics = topics.join(',');
        if (messageDatatypes && messageDatatypes.length > 0)
            parameters.messageDatatypes = messageDatatypes.join(',');
        if (categories && categories.length > 0) {
            parameters.categories = categories.join(',');
        }
        if (matchAllTopics !== undefined)
            parameters.matchAllTopics = matchAllTopics.toString();
        if (fileTypes !== undefined) parameters.fileTypes = fileTypes.join(',');
        if (metadataByTypeUuid)
            parameters.metadataByTypeUuid = JSON.stringify(metadataByTypeUuid);
        if (take) parameters.take = take.toString();
        if (skip) parameters.skip = skip.toString();
        if (sort) parameters.sort = sort;
        if (desc !== undefined)
            parameters.sortDirection = desc ? 'DESC' : 'ASC';
        if (health) parameters.health = health;
        const stateParameters = new URLSearchParams(parameters);
        for (const state of includeStates ?? []) {
            stateParameters.append('includeStates', state);
        }
        for (const state of excludeStates ?? []) {
            stateParameters.append('excludeStates', state);
        }

        const queryParameters = stateParameters.toString();
        const response: AxiosResponse<FilesDto> = await axios.get<FilesDto>(
            `/files?${queryParameters}`,
        );
        return response.data;
    } catch (error) {
        console.error('Error fetching overview:', error);
        throw error; // Rethrow or handle as appropriate
    }
};

export const fetchFile = async (uuid: string): Promise<FileWithTopicDto> => {
    try {
        const response: AxiosResponse<FileWithTopicDto> =
            await axios.get<FileWithTopicDto>(`/files/${uuid}`);
        return response.data;
    } catch (error) {
        console.error('Error fetching file:', error);
        throw error; // Rethrow or handle as appropriate
    }
};
/** The attachments indexed for the active version of an MCAP file. */
export const fetchMcapAttachments = async (
    uuid: string,
): Promise<McapAttachmentsDto> => {
    const response = await axios.get<McapAttachmentsDto>(
        `/files/${uuid}/attachments`,
    );
    return response.data;
};

/**
 * Resolves a download url for a file. `versionUuid` picks a specific - possibly
 * superseded - version; without it the active version is served.
 */
export const downloadFile = async (
    uuid: string,
    expires: boolean,

    // eslint-disable-next-line @typescript-eslint/naming-convention
    preview_only = false,
    versionUuid?: string,
    { signal }: { signal?: AbortSignal } = {},
): Promise<string> => {
    const response = await axios.get<DownloadResponseDto>(
        `/files/${uuid}/download`,
        {
            ...(signal ? { signal } : {}),
            params: {
                expires,
                // eslint-disable-next-line @typescript-eslint/naming-convention
                preview_only,
                ...(versionUuid ? { versionUuid } : {}),
            },
        },
    );
    return response.data.url;
};

export const filesOfMission = async (
    missionUUID: string,
    take: number,
    skip: number,
    fileTypes?: FileType[],
    filename?: string,
    categories?: string[],
    sort = 'filename',
    desc = false,
    health?: HealthStatus,
    startDate?: Date,
    endDate?: Date,
    topics?: string[],
    messageDatatypes?: string[],
    matchAllTopics = true,
    includeStates?: FileState[],
    excludeStates?: FileState[],
    dateField?: DateField,
): Promise<FilesDto> => {
    return fetchFilteredFiles({
        filename: filename ?? '',
        missionUUID,
        categories,
        matchAllTopics,
        fileTypes,
        take,
        skip,
        sort,
        desc,
        health,
        startDate,
        endDate,
        dateField,
        topics,
        messageDatatypes,
        includeStates,
        excludeStates,
    });
};

export const findOneByNameAndMission = async (
    filename: string,
    missionUUID: string,
): Promise<FileWithTopicDto> => {
    const response: AxiosResponse<FileWithTopicDto> =
        await axios.get<FileWithTopicDto>('files/oneByName', {
            params: {
                filename,
                uuid: missionUUID,
            },
        });
    return response.data;
};

export const getStorage = async (): Promise<StorageOverviewDto> => {
    const response: AxiosResponse<StorageOverviewDto> =
        await axios.get<StorageOverviewDto>('files/storage');
    return response.data;
};

/** Stored data by month, project, file type and mission */
export const getStorageInsights = async (): Promise<StorageInsightsDto> => {
    const response: AxiosResponse<StorageInsightsDto> =
        await axios.get<StorageInsightsDto>('files/storage/insights');
    return response.data;
};

/** Stored data per user who uploaded it; admins only (403 otherwise) */
export const getStorageUploaders = async (): Promise<StorageUploadersDto> => {
    const response: AxiosResponse<StorageUploadersDto> =
        await axios.get<StorageUploadersDto>(
            'files/storage/insights/uploaders',
        );
    return response.data;
};

export const getIsUploading = async (): Promise<boolean> => {
    const response: AxiosResponse<IsUploadingDto> =
        await axios.get('files/isUploading');
    return response.data.isUploading;
};

export const existsFile = async (
    uuid: string,
): Promise<FileExistsResponseDto> => {
    const response = await axios.get<FileExistsResponseDto>('/files/exists', {
        params: { uuid },
    });
    return response.data;
};

/** A link that anyone who has it can download the file with for 7 days. */
export const createDownloadLink = async (
    fileUuid: string,
    versionUuid?: string,
): Promise<DownloadLinkDto> => {
    const response = await axios.post<DownloadLinkDto>(
        `/files/${fileUuid}/download-links`,
        versionUuid ? { versionUuid } : {},
    );
    return response.data;
};

/** How many events of a file the audit log loads at a time */
export const FILE_EVENTS_PAGE = 100;

/** Events per request, well below the server's limit on `take` */
const FILE_EVENTS_PER_REQUEST = 1000;

/**
 * The newest `take` events of a file, in as many requests as it takes. An
 * event logged between two requests moves the later ones down by one, so
 * they may repeat an event, but never miss one.
 */
export const getFileEvents = async (
    fileUuid: string,
    take = FILE_EVENTS_PAGE,
): Promise<FileEventsDto> => {
    const data: FileEventsDto['data'] = [];
    const seen = new Set<string>();
    let count = 0;
    for (let skip = 0; skip < take; skip += FILE_EVENTS_PER_REQUEST) {
        const response = await axios.get<FileEventsDto>(
            `/files/${fileUuid}/events`,
            {
                params: {
                    skip,
                    take: Math.min(FILE_EVENTS_PER_REQUEST, take - skip),
                },
            },
        );
        count = response.data.count;
        for (const event of response.data.data) {
            if (seen.has(event.uuid)) continue;
            seen.add(event.uuid);
            data.push(event);
        }
        if (skip + FILE_EVENTS_PER_REQUEST >= count) break;
    }
    return { data, count };
};

export async function getFoxgloveLink(fileUuid: string): Promise<string> {
    const response = await axios.get<FoxgloveLinkResponseDto>(
        `files/${fileUuid}/foxglove-link`,
    );
    return response.data.url;
}

/**
 * Foxglove links of several files, in the order of the uuids, in as few
 * requests as the server's batch limit allows.
 */
export async function getFoxgloveLinks(fileUuids: string[]): Promise<string[]> {
    const urls: string[] = [];
    for (
        let start = 0;
        start < fileUuids.length;
        start += MAX_FOXGLOVE_LINK_BATCH_SIZE
    ) {
        const body: FoxgloveLinksDto = {
            fileUuids: fileUuids.slice(
                start,
                start + MAX_FOXGLOVE_LINK_BATCH_SIZE,
            ),
        };
        const response = await axios.post<FoxgloveLinksResponseDto>(
            'files/foxglove-links',
            body,
        );
        urls.push(...response.data.links.map((link) => link.url));
    }
    return urls;
}

/**
 * Returns which of the filenames already exist in the mission.
 */
export const existingFilenames = async (
    missionUUID: string,
    filenames: string[],
): Promise<string[]> => {
    if (filenames.length === 0) return [];
    const response = await axios.post<ExistingFilenamesResponseDto>(
        '/files/existingNames',
        { missionUUID, filenames },
    );
    return response.data.filenames;
};
