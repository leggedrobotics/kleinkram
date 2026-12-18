import type {
    FlatMissionDto,
    MissionsDto,
} from '@kleinkram/api-dto/types/mission/mission.dto';
import { AxiosResponse } from 'axios';
import qs from 'qs';
import axios from 'src/api/axios';
import type { MissionFilters } from 'src/services/mission-filters';

export const getMission = async (uuid: string): Promise<FlatMissionDto> => {
    const response: AxiosResponse<FlatMissionDto> =
        await axios.get<FlatMissionDto>(`/missions/${uuid}`);
    return response.data;
};

export const missionsOfProjectMinimal = async (
    projectUUID: string,
    take = 100,
    skip = 0,
    sortBy = 'createdAt',
    descending = false,
    searchParameters?: {
        name: string;
    },
    filters: MissionFilters = {},
): Promise<MissionsDto> => {
    if (!projectUUID) {
        return {
            data: [],
            count: 0,
            take,
            skip,
        };
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const parameters: Record<string, any> = {
        uuid: projectUUID,
        take,
        skip,
        sortBy,
        sortDirection: descending ? 'DESC' : 'ASC',
        minimal: true,
    };
    if (searchParameters?.name) {
        parameters.search = searchParameters.name;
    }
    if (Object.keys(filters).length > 0) {
        parameters.filters = JSON.stringify(filters);
    }
    const response: AxiosResponse<MissionsDto> = await axios.get<MissionsDto>(
        `/missions`,
        {
            params: parameters,
        },
    );
    return response.data;
};

export const missionsOfProject = async (
    projectUUID: string,
    take = 100,
    skip = 0,
    sortBy = 'createdAt',
    descending = false,
    searchParameters?: {
        name: string;
    },
    filters: MissionFilters = {},
): Promise<MissionsDto> => {
    if (!projectUUID) {
        return {
            data: [],
            count: 0,
            take,
            skip,
        };
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const parameters: Record<string, any> = {
        uuid: projectUUID,
        take,
        skip,
        sortBy,
        sortDirection: descending ? 'DESC' : 'ASC',
    };
    if (searchParameters?.name) {
        parameters.search = searchParameters.name;
    }
    if (Object.keys(filters).length > 0) {
        parameters.filters = JSON.stringify(filters);
    }
    const response: AxiosResponse<MissionsDto> = await axios.get<MissionsDto>(
        `/missions`,
        {
            params: parameters,
        },
    );
    return response.data;
};

export const getMissions = async (uuids: string[]): Promise<MissionsDto> => {
    const response: AxiosResponse<MissionsDto> = await axios.get<MissionsDto>(
        '/missions',
        {
            // Return every requested mission, not just the default page of 100.
            params: { missionUuids: uuids, take: uuids.length },
            paramsSerializer: (parameters) => {
                return qs.stringify(parameters, {
                    arrayFormat: 'repeat',
                });
            },
        },
    );
    return response.data;
};

/**
 * Missions whose project matches `projectPattern` and, if given, whose name
 * matches `missionPattern` (`*` matches anything).
 */
export const missionsMatching = async (
    projectPattern: string,
    missionPattern: string | undefined,
    take: number,
): Promise<MissionsDto> => {
    const response = await axios.get<MissionsDto>('/missions', {
        params: {
            projectPatterns: [projectPattern],
            ...(missionPattern === undefined
                ? {}
                : { missionPatterns: [missionPattern] }),
            take,
        },
        paramsSerializer: (parameters) =>
            qs.stringify(parameters, { arrayFormat: 'repeat' }),
    });
    return response.data;
};

/** The newest missions the user can see. */
export const recentMissions = async (take: number): Promise<MissionsDto> => {
    const response = await axios.get<MissionsDto>('/missions', {
        params: { take, sortBy: 'createdAt', sortDirection: 'DESC' },
    });
    return response.data;
};

/** Missions in any project whose name contains every word of `search`. */
export const searchMissions = async (
    search: string,
    take: number,
): Promise<MissionsDto> => {
    const response = await axios.get<MissionsDto>('/missions', {
        params: { search, take },
    });
    return response.data;
};
