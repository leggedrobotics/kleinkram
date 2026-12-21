import type { MissionReadmeDto } from '@kleinkram/api-dto/types/mission/mission-readme.dto';
import axios from 'src/api/axios';

/**
 * Fails with 409 if the README file is not at `baseVersionUuid` (null: there
 * is none) anymore.
 */
export const updateMissionReadme = async (
    missionUUID: string,
    content: string,
    baseVersionUuid: string | null,
): Promise<MissionReadmeDto> => {
    const response = await axios.put<MissionReadmeDto>(
        `/missions/${missionUUID}/readme`,
        { content, baseVersionUuid },
    );
    return response.data;
};

/**
 * Shows a Markdown file or PDF of the mission as its README, or with null,
 * the file called README.md again.
 */
export const setMissionReadmeFile = async (
    missionUuid: string,
    fileUuid: string | null,
): Promise<void> => {
    await axios.put(`/missions/${missionUuid}/readme-file`, { fileUuid });
};

export const createMission = async (
    name: string,
    projectUUID: string,
    metadata: Record<string, string>,
) => {
    const response = await axios.post('/missions', {
        name,
        projectUUID,
        metadata,
    });
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return
    return response.data;
};

export const moveMission = async (missionUUID: string, projectUUID: string) => {
    const response = await axios.post(
        `/missions/${missionUUID}/move`,
        {},
        { params: { projectUUID } },
    );
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return
    return response.data;
};

/**
 * Deletes the missions together with their files, all or none. Fails with 409
 * if the missions hold a different number of files than `expectedFileCount`.
 */
export const deleteMissions = async (
    missionUUIDs: string[],
    expectedFileCount: number,
) => {
    const response = await axios.delete('/missions', {
        data: { missionUUIDs, expectedFileCount },
    });
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return
    return response.data;
};

export const updateMissionMetadata = async (
    missionUUID: string,
    metadata: Record<string, string>,
) => {
    const response = await axios.post(`/missions/${missionUUID}/metadata`, {
        metadata,
    });
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return
    return response.data;
};

export const updateMissionName = async (missionUUID: string, name: string) => {
    const response = await axios.patch(`/missions/${missionUUID}/name`, {
        name,
    });
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return
    return response.data;
};
