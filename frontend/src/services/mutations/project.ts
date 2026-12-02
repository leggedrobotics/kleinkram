import type { ProjectReadmeDto } from '@kleinkram/api-dto/types/project/project-readme.dto';
import type { ProjectStarDto } from '@kleinkram/api-dto/types/project/project-star.dto';
import { AccessGroupRights } from '@kleinkram/shared';
import axios from 'src/api/axios';

export const createProject = async (
    name: string,
    description: string,
    requiredMetadataTypes: string[],
    accessGroups: (
        | { accessGroupUUID: string; rights: AccessGroupRights }
        | { userUUID: string; rights: AccessGroupRights }
    )[],
    removedDefaultGroups: string[],
    autoRecoverMcap = true,
) => {
    const response = await axios.post('/projects', {
        name,
        description,
        requiredMetadataTypes,
        accessGroups,
        removedDefaultGroups,
        autoRecoverMcap,
    });
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return
    return response.data;
};

export const updateProject = async (
    projectUUID: string,
    name: string,
    description: string,
    autoConvert: boolean,
    foxglovePreviewEnabled: boolean,
    autoRecoverMcap?: boolean,
) => {
    const response = await axios.put(`/projects/${projectUUID}`, {
        name,
        description,
        autoConvert,
        foxglovePreviewEnabled,
        ...(autoRecoverMcap === undefined ? {} : { autoRecoverMcap }),
    });
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return
    return response.data;
};

/** Fails with 409 if the README is not at `baseVersion` (0: none) anymore. */
export const updateProjectReadme = async (
    projectUUID: string,
    content: string,
    baseVersion: number,
): Promise<ProjectReadmeDto> => {
    const response = await axios.put<ProjectReadmeDto>(
        `/projects/${projectUUID}/readme`,
        { content, baseVersion },
    );
    return response.data;
};

export const deleteProject = async (projectUUID: string) => {
    const response = await axios.delete(`/projects/${projectUUID}`);
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return
    return response.data;
};

export const updateProjectMetadataTypes = async (
    projectUUID: string,
    metadataTypeUUIDs: string[],
) => {
    const response = await axios.put(
        `/projects/${projectUUID}/metadata-types`,
        { metadataTypeUUIDs },
    );
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return
    return response.data;
};

export const starProject = async (
    projectUUID: string,
): Promise<ProjectStarDto> => {
    const response = await axios.post<ProjectStarDto>(
        `/projects/${projectUUID}/star`,
    );
    return response.data;
};

export const unstarProject = async (
    projectUUID: string,
): Promise<ProjectStarDto> => {
    const response = await axios.delete<ProjectStarDto>(
        `/projects/${projectUUID}/star`,
    );
    return response.data;
};
