import type { AccessGroupAuditLogsDto } from '@kleinkram/api-dto/types/access-control/access-group-audit-logs.dto';
import type { AccessGroupDto } from '@kleinkram/api-dto/types/access-control/access-group.dto';
import type { AccessGroupsDto } from '@kleinkram/api-dto/types/access-control/access-groups.dto';
import type { MyAccessDto } from '@kleinkram/api-dto/types/access-control/my-access.dto';
import type { ProjectAccessListDto } from '@kleinkram/api-dto/types/access-control/project-access.dto';
import { AccessGroupType } from '@kleinkram/shared';
import { AxiosResponse } from 'axios';
import axios from 'src/api/axios';

export const searchAccessGroups = async (
    search: string,
    type: AccessGroupType | undefined,
    skip: number,
    take: number,
): Promise<AccessGroupsDto> => {
    const parameters: {
        take: number;
        search: string;
        skip: number;
        type: AccessGroupType | undefined;
    } = {
        search,
        skip,
        type,
        take,
    };

    const response: AxiosResponse<AccessGroupsDto> = await axios.get(
        '/access-groups',
        {
            params: parameters,
        },
    );

    return response.data;
};

/**
 * The access groups the current user is an active member of. Works for every
 * user, unlike {@link searchAccessGroups} which needs create rights.
 */
export const listMyAccessGroups = async (
    search: string,
    skip: number,
    take: number,
): Promise<AccessGroupsDto> => {
    const response: AxiosResponse<AccessGroupsDto> = await axios.get(
        '/users/me/access-groups',
        { params: { search, skip, take } },
    );
    return response.data;
};

export const getAccessGroup = async (uuid: string): Promise<AccessGroupDto> => {
    const response = await axios.get(`/access-groups/${uuid}`);
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return
    return response.data;
};

export const getProjectAccess = async (
    projectUUID: string,
): Promise<ProjectAccessListDto> => {
    const response = await axios.get(`/projects/${projectUUID}/access`);
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return
    return response.data;
};

/** The current user's own rights on a project or mission, and their sources */
export const getMyAccess = async (
    resource: 'projects' | 'missions',
    uuid: string,
): Promise<MyAccessDto> => {
    const response = await axios.get<MyAccessDto>(
        `/${resource}/${uuid}/my-access`,
    );
    return response.data;
};

export const getAccessGroupAuditLogs = async (
    uuid: string,
): Promise<AccessGroupAuditLogsDto> => {
    const response = await axios.get(`/access-groups/${uuid}/audit-logs`);
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return
    return response.data;
};
