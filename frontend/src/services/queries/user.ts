import type { PermissionsDto } from '@kleinkram/api-dto/types/permissions.dto';
import type { ApiKeysDto } from '@kleinkram/api-dto/types/user/api-keys.dto';
import type { CurrentAPIUserDto } from '@kleinkram/api-dto/types/user/current-api-user.dto';
import type { SessionsDto } from '@kleinkram/api-dto/types/user/session.dto';
import type { SignInEventsDto } from '@kleinkram/api-dto/types/user/sign-in-event.dto';
import type { SignedOutDto } from '@kleinkram/api-dto/types/user/sign-out-user.dto';
import type {
    DisableUserDto,
    UserDisabledDto,
    UserOffboardingDto,
} from '@kleinkram/api-dto/types/user/user-offboarding.dto';
import type { UserSearchResultsDto } from '@kleinkram/api-dto/types/user/user-search.dto';
import { AxiosResponse } from 'axios';
import axios from 'src/api/axios';

export const searchUsers = async (
    search: string,
): Promise<UserSearchResultsDto> => {
    if (search === '') {
        return {
            users: [],
            count: 0,
        };
    }
    const response: AxiosResponse<UserSearchResultsDto> =
        await axios.get<UserSearchResultsDto>('/users/search', {
            params: { search },
        });
    return response.data;
};

export const getMe = async (): Promise<CurrentAPIUserDto> => {
    const response = await axios.get<CurrentAPIUserDto>('/users/me');
    const user = response.data;
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    if (!user) throw new Error('User not found');
    return user;
};

export const getPermissions = async (): Promise<PermissionsDto> => {
    const response: AxiosResponse<PermissionsDto> = await axios.get(
        '/users/me/permissions',
    );
    return response.data;
};

export const getMyApiKeys = async (
    take: number,
    skip: number,
    sortBy: string,
    descending = false,
): Promise<ApiKeysDto> => {
    const parameters: Record<string, string> = {
        take: take.toString(),
        skip: skip.toString(),
        sortBy: sortBy,
        sortOrder: descending ? 'DESC' : 'ASC',
    };

    const response = await axios.get<ApiKeysDto>('/users/me/api-keys', {
        params: parameters,
    });
    return response.data;
};

export const getMySessions = async (): Promise<SessionsDto> => {
    const response = await axios.get<SessionsDto>('/users/me/sessions');
    return response.data;
};

export const getMySignIns = async (): Promise<SignInEventsDto> => {
    const response = await axios.get<SignInEventsDto>('/users/me/sign-ins');
    return response.data;
};

export const revokeMySession = async (uuid: string): Promise<void> => {
    await axios.delete(`/users/me/sessions/${encodeURIComponent(uuid)}`);
};

export const revokeMyOtherSessions = async (
    revokeApiKeys: boolean,
): Promise<SignedOutDto> => {
    const response = await axios.post<SignedOutDto>(
        '/users/me/sessions/revoke-others',
        { revokeApiKeys },
    );
    return response.data;
};

/** Admins only: ends every session of the user, and the personal API keys if asked. */
export const signOutUser = async (
    uuid: string,
    revokeApiKeys: boolean,
): Promise<SignedOutDto> => {
    const response = await axios.post<SignedOutDto>(
        `/users/${encodeURIComponent(uuid)}/sessions/revoke`,
        { revokeApiKeys },
    );
    return response.data;
};

export const changeUserEmail = async (
    uuid: string,
    email: string,
): Promise<void> => {
    await axios.put(`/users/${encodeURIComponent(uuid)}/email`, { email });
};

export const getUserOffboarding = async (
    uuid: string,
): Promise<UserOffboardingDto> => {
    const response = await axios.get<UserOffboardingDto>(
        `/users/${encodeURIComponent(uuid)}/offboarding`,
    );
    return response.data;
};

export const disableUser = async (
    uuid: string,
    body: DisableUserDto,
): Promise<UserDisabledDto> => {
    const response = await axios.post<UserDisabledDto>(
        `/users/${encodeURIComponent(uuid)}/disable`,
        body,
    );
    return response.data;
};

export const enableUser = async (uuid: string): Promise<void> => {
    await axios.post(`/users/${encodeURIComponent(uuid)}/enable`);
};
