import type { FileEventsDto } from '@kleinkram/api-dto/types/file/file-event.dto';
import type {
    ApiKeyRequestsDto,
    CreatedPersonalApiKeyDto,
    CreatePersonalApiKeyDto,
    PersonalApiKeyDto,
    PersonalApiKeysDto,
} from '@kleinkram/api-dto/types/user/personal-api-key.dto';
import axios from 'src/api/axios';

const keyPath = (uuid: string): string =>
    `/api-keys/${encodeURIComponent(uuid)}`;

export const getPersonalApiKeys = async (
    take: number,
    skip: number,
): Promise<PersonalApiKeysDto> => {
    const response = await axios.get<PersonalApiKeysDto>('/api-keys', {
        params: { take, skip },
    });
    return response.data;
};

export const createPersonalApiKey = async (
    body: CreatePersonalApiKeyDto,
): Promise<CreatedPersonalApiKeyDto> => {
    const response = await axios.post<CreatedPersonalApiKeyDto>(
        '/api-keys',
        body,
    );
    return response.data;
};

export const renamePersonalApiKey = async (
    uuid: string,
    name: string,
): Promise<PersonalApiKeyDto> => {
    const response = await axios.patch<PersonalApiKeyDto>(keyPath(uuid), {
        name,
    });
    return response.data;
};

export const regeneratePersonalApiKey = async (
    uuid: string,
    expiresAt: Date,
): Promise<CreatedPersonalApiKeyDto> => {
    const response = await axios.post<CreatedPersonalApiKeyDto>(
        `${keyPath(uuid)}/regenerate`,
        { expiresAt },
    );
    return response.data;
};

export const revokePersonalApiKey = async (uuid: string): Promise<void> => {
    await axios.delete(keyPath(uuid));
};

export const getApiKeyRequests = async (
    uuid: string,
    take: number,
    skip: number,
): Promise<ApiKeyRequestsDto> => {
    const response = await axios.get<ApiKeyRequestsDto>(
        `${keyPath(uuid)}/requests`,
        { params: { take, skip } },
    );
    return response.data;
};

export const getApiKeyFileEvents = async (
    uuid: string,
    take: number,
    skip: number,
): Promise<FileEventsDto> => {
    const response = await axios.get<FileEventsDto>(
        `${keyPath(uuid)}/file-events`,
        { params: { take, skip } },
    );
    return response.data;
};
