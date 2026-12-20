import type { MissionsDto } from '@kleinkram/api-dto';
import type { AccessCandidatesDto } from '@kleinkram/api-dto/types/access-control/access-candidate.dto';
import type { AccessGroupAuditLogsDto } from '@kleinkram/api-dto/types/access-control/access-group-audit-logs.dto';
import type { AccessGroupDto } from '@kleinkram/api-dto/types/access-control/access-group.dto';
import type { DefaultRights } from '@kleinkram/api-dto/types/access-control/default-rights';
import type { MyAccessDto } from '@kleinkram/api-dto/types/access-control/my-access.dto';
import type { ProjectAccessListDto } from '@kleinkram/api-dto/types/access-control/project-access.dto';
import type { ActionWorkersDto } from '@kleinkram/api-dto/types/action-workers.dto';
import type { CategoriesDto } from '@kleinkram/api-dto/types/category.dto';
import type { FileEventsDto } from '@kleinkram/api-dto/types/file/file-event.dto';
import type { FileWithTopicDto } from '@kleinkram/api-dto/types/file/file.dto';
import type { McapAttachmentsDto } from '@kleinkram/api-dto/types/file/mcap-attachment.dto';
import type { MetadataTypeDto } from '@kleinkram/api-dto/types/metadata/metadata.dto';
import type { FlatMissionDto } from '@kleinkram/api-dto/types/mission/mission.dto';
import type {
    PermissionsDto,
    ProjectPermissions,
} from '@kleinkram/api-dto/types/permissions.dto';
import type { ProjectWithRequiredMetadataTypesDto } from '@kleinkram/api-dto/types/project/project-with-required-metadata-types.dto';
import type { ProjectsDto } from '@kleinkram/api-dto/types/project/projects.dto';
import type { StorageInsightsDto } from '@kleinkram/api-dto/types/storage-insights.dto';
import type { StorageOverviewDto } from '@kleinkram/api-dto/types/storage-overview.dto';
import type { StorageUploadersDto } from '@kleinkram/api-dto/types/storage-uploaders.dto';
import type { ApiKeysDto } from '@kleinkram/api-dto/types/user/api-keys.dto';
import type { CurrentAPIUserDto } from '@kleinkram/api-dto/types/user/current-api-user.dto';
import type { UserSearchResultsDto } from '@kleinkram/api-dto/types/user/user-search.dto';
import {
    AccessGroupRights,
    PersonalApiKeyStatus,
    rightsRequiredToRunAction,
    UserRole,
} from '@kleinkram/shared';
import {
    ThrowOnError,
    useQuery,
    UseQueryReturnType,
} from '@tanstack/vue-query';
import { isAxiosError } from 'axios';
import { awaitsNewVersion } from 'src/composables/awaits-new-version';
import { getUser } from 'src/services/auth';
import {
    getAccessGroup,
    getAccessGroupAuditLogs,
    getMyAccess,
    getProjectAccess,
    searchAccessCandidates,
} from 'src/services/queries/access';
import { getPersonalApiKeys } from 'src/services/queries/api-key';
import { getCategories } from 'src/services/queries/categories';
import {
    fetchFile,
    fetchMcapAttachments,
    getFileEvents,
    getIsUploading,
    getStorage,
    getStorageInsights,
    getStorageUploaders,
} from 'src/services/queries/file';
import { getMetadataTypes } from 'src/services/queries/metadata';
import {
    getMission,
    getMissions,
    missionsOfProjectMinimal,
} from 'src/services/queries/mission';
import {
    filteredProjects,
    getProject,
    getProjectDefaultAccess,
} from 'src/services/queries/project';
import {
    getMyApiKeys,
    getPermissions,
    searchUsers,
} from 'src/services/queries/user';
import { allWorkers } from 'src/services/queries/worker';
import { QueryURLHandler } from 'src/services/query-handler';
import { computed, ComputedRef, ref, Ref, unref } from 'vue';
import { useRouter } from 'vue-router';

export const usePermissionsQuery = (): UseQueryReturnType<
    PermissionsDto | null,
    Error
> => {
    return useQuery<PermissionsDto | null>({
        queryKey: ['permissions'],
        queryFn: () => {
            return getPermissions();
        },
    });
};

/**
 * Fetches the user data
 */
export const useUser = (): UseQueryReturnType<
    CurrentAPIUserDto | null,
    Error
> => {
    return useQuery<CurrentAPIUserDto | null>({
        queryKey: ['user'],
        queryFn: () => getUser(),
    });
};

/**
 * Fetches API key metadata for the current user
 * @param take
 * @param skip
 * @param sortBy
 * @param descending
 */
export const useMyApiKeys = (
    take: Ref<number>,
    skip: Ref<number>,
    sortBy: Ref<string>,
    descending: Ref<boolean>,
): UseQueryReturnType<ApiKeysDto | null, Error> => {
    return useQuery<ApiKeysDto | null>({
        queryKey: ['apiKeys', { take, skip, sortBy, descending }],
        queryFn: () =>
            getMyApiKeys(
                take.value,
                skip.value,
                sortBy.value,
                descending.value,
            ),
    });
};

export const getPermissionForProject = (
    projectUuid: string | undefined,
    permissions: PermissionsDto | undefined,
): AccessGroupRights => {
    if (permissions === undefined) return 0;
    if (permissions.role === UserRole.ADMIN) return AccessGroupRights._ADMIN;

    // Only actual grants count, as in the backend `canAccessProject`.
    // `defaultPermission` describes global rights (e.g. creating projects),
    // not a floor on every project.
    const project = permissions.projects.find(
        (p: ProjectPermissions) => p.uuid === projectUuid,
    );

    return (project?.access as AccessGroupRights | undefined) ?? 0;
};

export const getPermissionForMission = (
    missionUuid: string | undefined,
    permissions: PermissionsDto | undefined,
): AccessGroupRights => {
    if (permissions === undefined) return 0;
    if (permissions.role === UserRole.ADMIN) return AccessGroupRights._ADMIN;

    // Only actual grants count, as in the backend `canUserAccessMission`.
    const mission = permissions.missions.find(
        (m: { uuid: string; access: number }) => m.uuid === missionUuid,
    );

    return (mission?.access as AccessGroupRights | undefined) ?? 0;
};

export const canCreateProject = (
    permissions: PermissionsDto | null | undefined,
): boolean => {
    if (!permissions) return false;
    if (permissions.role === UserRole.ADMIN) return true;

    return permissions.defaultPermission >= AccessGroupRights.CREATE;
};

export const canCreateMission = (
    projectUuid: string | undefined,
    permissions: PermissionsDto | null | undefined,
): boolean => {
    if (!permissions) return false;
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    if (projectUuid === null) return false;
    const permission = getPermissionForProject(projectUuid, permissions);
    return permission >= AccessGroupRights.CREATE;
};

/**
 * Creating an action template, or a new version of one, needs the same global
 * create permission as creating a project (`CreateGuard` in the backend).
 */
export const canCreateActionTemplate = (
    permissions: PermissionsDto | null | undefined,
): boolean => canCreateProject(permissions);

/**
 * Whether the user may launch an action that requires `requiredRights` on
 * every given mission. Mirrors the backend `CreateActionGuard`: the rights
 * granted through the project or through the mission itself must reach the
 * template's access rights.
 */
export const canLaunchActionOnMissions = (
    missions: { missionUuid: string; projectUuid: string | undefined }[],
    requiredRights: AccessGroupRights,
    permissions: PermissionsDto | null | undefined,
): boolean => {
    if (!permissions) return false;
    if (missions.length === 0) return false;

    return missions.every(({ missionUuid, projectUuid }) => {
        const permission: AccessGroupRights = Math.max(
            getPermissionForProject(projectUuid, permissions),
            getPermissionForMission(missionUuid, permissions),
        );
        return permission >= requiredRights;
    });
};

/**
 * Effective rights on a mission: the higher of what the project and the
 * mission itself grant (as in the backend `canUserAccessMission`).
 */
export const getEffectiveMissionRights = (
    missionUuid: string | undefined,
    projectUuid: string | undefined,
    permissions: PermissionsDto | null | undefined,
): AccessGroupRights => {
    if (!permissions) return 0;
    return Math.max(
        getPermissionForProject(projectUuid, permissions),
        getPermissionForMission(missionUuid, permissions),
    );
};

/** CREATE on a mission, e.g. to upload files into it. */
export const canCreateInMission = (
    missionUuid: string | undefined,
    projectUuid: string | undefined,
    permissions: PermissionsDto | null | undefined,
): boolean =>
    getEffectiveMissionRights(missionUuid, projectUuid, permissions) >=
    AccessGroupRights.CREATE;

/**
 * Whether the user holds `rights` on at least one project or mission. Used
 * for entry points that pick the target later (e.g. the global "New" menu).
 */
export const hasRightsAnywhere = (
    rights: AccessGroupRights,
    permissions: PermissionsDto | null | undefined,
): boolean =>
    hasProjectRightsAnywhere(rights, permissions) ||
    (permissions?.missions.some((m) => m.access >= rights) ?? false);

/** Like {@link hasRightsAnywhere}, but only counts project-level rights. */
export const hasProjectRightsAnywhere = (
    rights: AccessGroupRights,
    permissions: PermissionsDto | null | undefined,
): boolean => {
    if (!permissions) return false;
    if (permissions.role === UserRole.ADMIN) return true;
    return permissions.projects.some(
        (p) => (p.access as AccessGroupRights) >= rights,
    );
};

/**
 * Maps the requested mission UUIDs to launch targets, or returns undefined
 * until every one of them has been loaded. Checking only the loaded subset
 * could enable a launch the backend rejects for a mission not yet seen.
 */
export const resolveLaunchTargets = (
    requestedUuids: string[],
    loaded: { uuid: string; project: { uuid: string } }[] | undefined,
): { missionUuid: string; projectUuid: string }[] | undefined => {
    if (!loaded) return undefined;
    const byUuid = new Map(loaded.map((m) => [m.uuid, m.project.uuid]));
    if (!requestedUuids.every((uuid) => byUuid.has(uuid))) return undefined;
    return requestedUuids.map((uuid) => ({
        missionUuid: uuid,
        projectUuid: byUuid.get(uuid) ?? '',
    }));
};

/**
 * Canceling an action: admins, or anyone with the rights to launch it on the
 * mission, its creator included (CancelActionGuard in the backend).
 */
export const canCancelAction = (
    action: {
        mission: { uuid: string; project: { uuid: string } };
        template: { accessRights: AccessGroupRights };
    },
    permissions: PermissionsDto | null | undefined,
): boolean => {
    if (!permissions) return false;
    if (permissions.role === UserRole.ADMIN) return true;
    return (
        getEffectiveMissionRights(
            action.mission.uuid,
            action.mission.project.uuid,
            permissions,
        ) >= rightsRequiredToRunAction(action.template.accessRights)
    );
};

export const canModifyProject = (
    projectUuid: string | undefined,
    permissions: PermissionsDto | null | undefined,
): boolean => {
    if (!permissions) return false;
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    if (projectUuid === null) return false;
    const permission = getPermissionForProject(projectUuid, permissions);
    return permission >= AccessGroupRights.WRITE;
};

/**
 * Rights on a set of files, as the backend's FileGuardService checks them:
 * admins pass, everyone needs `rights` on the files' mission or project, and
 * for files they created only the Create it took to upload them.
 */
export const canModifyFiles = (
    files: { creator?: { uuid: string } | null }[],
    missionUuid: string | undefined,
    projectUuid: string | undefined,
    rights: AccessGroupRights,
    userUuid: string | undefined,
    permissions: PermissionsDto | null | undefined,
): boolean => {
    if (!permissions || files.length === 0) return false;
    if (permissions.role === UserRole.ADMIN) return true;
    const held = getEffectiveMissionRights(
        missionUuid,
        projectUuid,
        permissions,
    );
    if (held >= rights) return true;
    return (
        held >= AccessGroupRights.CREATE &&
        userUuid !== undefined &&
        files.every((file) => file.creator?.uuid === userUuid)
    );
};

/**
 * Moving files out of a mission needs Delete there, also for their creator
 * (FileGuardService.canMoveFiles in the backend).
 */
export const canMoveFilesOutOf = (
    missionUuid: string | undefined,
    projectUuid: string | undefined,
    permissions: PermissionsDto | null | undefined,
): boolean => {
    if (!permissions) return false;
    if (permissions.role === UserRole.ADMIN) return true;
    return (
        getEffectiveMissionRights(missionUuid, projectUuid, permissions) >=
        AccessGroupRights.DELETE
    );
};

export const canModifyMission = (
    missionUuid: string | undefined,
    projectUuid: string | undefined,
    permissions: PermissionsDto | null | undefined,
): boolean => {
    if (!permissions) return false;
    if (!missionUuid && !projectUuid) return false;

    const projectPermission = getPermissionForProject(projectUuid, permissions);
    if (projectPermission >= AccessGroupRights.WRITE) return true;

    const missionPermission = getPermissionForMission(missionUuid, permissions);
    if (missionPermission >= AccessGroupRights.WRITE) return true;

    return false;
};

export const canDeleteMission = (
    missionUuid: string | undefined,
    projectUuid: string | undefined,
    permissions: PermissionsDto | null | undefined,
): boolean => {
    if (!permissions) return false;
    if (!missionUuid && !projectUuid) return false;

    const projectPermission = getPermissionForProject(projectUuid, permissions);
    if (projectPermission >= AccessGroupRights.DELETE) return true;

    const missionPermission = getPermissionForMission(missionUuid, permissions);
    return missionPermission >= AccessGroupRights.DELETE;
};

export const canDeleteProject = (
    projectUuid: string | undefined,
    permissions: PermissionsDto | null | undefined,
): boolean => {
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    if (projectUuid === null) return false;
    if (!permissions) return false;
    const permission = getPermissionForProject(projectUuid, permissions);
    return permission >= AccessGroupRights.DELETE;
};

export const useProjectQuery = (
    projectUuid: Ref<string | undefined> | string | undefined,
): UseQueryReturnType<ProjectWithRequiredMetadataTypesDto, Error> =>
    useQuery<ProjectWithRequiredMetadataTypesDto>({
        queryKey: ['project', projectUuid],
        queryFn: (): Promise<ProjectWithRequiredMetadataTypesDto> => {
            return getProject(unref(projectUuid) ?? '');
        },
        enabled: () => unref(projectUuid) !== undefined,
    });

/**
 * Fetches the mission for a given mission UUID
 * @param missionUuid
 * @param throwOnError
 * @param retryDelay
 */
export const useMission = (
    missionUuid: Ref<string | undefined> | string,
    throwOnError?: ThrowOnError<
        FlatMissionDto,
        Error,
        FlatMissionDto,
        readonly unknown[]
    >,
    retryDelay = 1000,
): UseQueryReturnType<FlatMissionDto | undefined, Error> => {
    if (typeof missionUuid === 'string') {
        missionUuid = ref(missionUuid);
    }

    // @ts-ignore
    return useQuery<FlatMissionDto>({
        queryKey: ['mission', missionUuid],
        queryFn: () => getMission(missionUuid.value ?? ''),
        enabled: computed(
            () => missionUuid.value !== undefined && missionUuid.value !== '',
        ),
        retryDelay,
        throwOnError,
    });
};

export const useManyMissions = (
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    missionUuid: ComputedRef<(string | any[])[]>,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    allMissionUUIDs: ComputedRef<any[]>,
    hasMissionUUIDs: ComputedRef<boolean>,
): UseQueryReturnType<MissionsDto | undefined, Error> => {
    return useQuery<MissionsDto>({
        queryKey: missionUuid,
        // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
        queryFn: () => getMissions(allMissionUUIDs.value),
        enabled: hasMissionUUIDs,
    });
};

/**
 * Register a handler for the case when the user does not have permission to access a resource
 *
 * Redirects the user to the 403 page if the error is a 403 error
 *
 * @param isLoadingError
 * @param uuid
 * @param resourceName
 * @param error
 */
export const useHandler = (): Ref<QueryURLHandler, QueryURLHandler> => {
    const handler: Ref<QueryURLHandler> = ref(
        new QueryURLHandler(),
    ) as unknown as Ref<QueryURLHandler>;
    handler.value.setRouter(useRouter());

    return handler;
};

export const useIsUploading = (): Ref<boolean> | Ref<undefined> => {
    const { data: isUploading } = useQuery<boolean>({
        queryKey: ['isUploading'],
        queryFn: () => getIsUploading(),
        refetchInterval: 5000,
    });

    return isUploading;
};

/**
 * Fetches the default rights for creating a new project. The default rights
 * of a new project consists of the following rights:
 *
 * - DELETE access for the creator
 * - inherited rights from the affiliation group
 *
 */
export const useProjectDefaultAccess = (): UseQueryReturnType<
    DefaultRights | undefined,
    Error
> => {
    return useQuery<DefaultRights>({
        queryKey: ['defaultRights'],
        queryFn: getProjectDefaultAccess,
    });
};

export const useProjectAccessRights: (
    projectAccessUuid: string,
) => UseQueryReturnType<ProjectAccessListDto | undefined, Error> = (
    projectAccessUuid,
) => {
    return useQuery<ProjectAccessListDto>({
        queryKey: ['projectAccess', projectAccessUuid],
        queryFn: () => getProjectAccess(projectAccessUuid),
    });
};

/**
 * The current user's own rights on a mission, or on a project when no mission
 * is given. Keyed under `projectAccess`, so saving access rights refreshes it.
 */
export const useMyAccess = (
    projectUuid: Ref<string | undefined>,
    missionUuid?: Ref<string | undefined>,
): UseQueryReturnType<MyAccessDto, Error> => {
    return useQuery<MyAccessDto>({
        queryKey: computed(() => [
            'projectAccess',
            'mine',
            projectUuid.value,
            missionUuid?.value,
        ]),
        queryFn: () =>
            missionUuid?.value
                ? getMyAccess('missions', missionUuid.value)
                : getMyAccess('projects', projectUuid.value ?? ''),
        enabled: computed(() => !!projectUuid.value || !!missionUuid?.value),
    });
};

export const useStorageOverview = (): UseQueryReturnType<
    StorageOverviewDto | undefined,
    Error
> => {
    return useQuery<StorageOverviewDto>({
        queryFn: () => getStorage(),
        queryKey: ['storage'],
    });
};

export const useStorageInsights = (): UseQueryReturnType<
    StorageInsightsDto | undefined,
    Error
> => {
    return useQuery<StorageInsightsDto>({
        queryFn: () => getStorageInsights(),
        queryKey: ['storage', 'insights'],
    });
};

/** Stored data per uploader; only fetched when `enabled` (admins) */
export const useStorageUploaders = (
    enabled: Ref<boolean>,
): UseQueryReturnType<StorageUploadersDto | undefined, Error> => {
    return useQuery<StorageUploadersDto>({
        queryFn: () => getStorageUploaders(),
        queryKey: ['storage', 'uploaders'],
        enabled,
    });
};

export const useFilteredProjects = (
    take: number | ComputedRef<number> | Ref<number>,
    skip: number | ComputedRef<number> | Ref<number>,
    sortBy: string | ComputedRef<string> | Ref<string>,
    descending: boolean | ComputedRef<boolean> | Ref<boolean>,
    searchParameter?:
        | Record<string, string>
        | ComputedRef<Record<string, string>>
        | Ref<Record<string, string>>,
): UseQueryReturnType<ProjectsDto | undefined, Error> => {
    return useQuery<ProjectsDto>({
        queryKey: ['projects', take, skip, sortBy, descending, searchParameter],
        queryFn: () => {
            const _take = typeof take === 'number' ? take : take.value;

            const _skip = typeof skip === 'number' ? skip : skip.value;
            const _sortBy = typeof sortBy === 'string' ? sortBy : sortBy.value;

            const _descending =
                typeof descending === 'boolean' ? descending : descending.value;

            const _searchParameter: Record<string, string> =
                // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
                (typeof searchParameter?.value === 'object'
                    ? searchParameter.value
                    : (searchParameter as Record<string, string>)) ?? {};

            return filteredProjects(
                _take,
                _skip,
                _sortBy,
                _descending,
                _searchParameter,
            );
        },
    });
};

export const useMissionsOfProjectMinimal = (
    projectUuid: string | Ref<string | undefined>,
    take: number,
    skip: number,
): UseQueryReturnType<MissionsDto | undefined, Error> => {
    return useQuery<MissionsDto>({
        queryKey: ['missions', projectUuid],
        queryFn: () =>
            missionsOfProjectMinimal(unref(projectUuid) ?? '', take, skip),
    });
};

export const useWorkers = (): UseQueryReturnType<
    ActionWorkersDto | undefined,
    Error
> => {
    return useQuery<ActionWorkersDto>({
        queryKey: ['worker'],
        queryFn: () => allWorkers(),
        refetchInterval: 10_000,
    });
};

export const useUserSearch = (
    search: Ref<string>,
): UseQueryReturnType<UserSearchResultsDto | undefined, Error> => {
    return useQuery<UserSearchResultsDto>({
        queryKey: ['userSearch', search],
        queryFn: () => {
            if (search.value === '')
                return {
                    users: [],
                    count: 0,
                };
            return searchUsers(search.value);
        },
    });
};

export const useAllMetadataTypes = (): UseQueryReturnType<
    MetadataTypeDto[],
    Error
> => {
    return useQuery<MetadataTypeDto[]>({
        queryKey: ['metadataTypes'],
        queryFn: getMetadataTypes,
    });
};

/**
 * The newest `take` events of a file. Each refresh loads all of them again, so
 * events that changed since, such as the count of a repeated download, are
 * current too.
 */
export const useFileEvents = (
    fileUuid: Ref<string | undefined>,
    take: Ref<number>,
): UseQueryReturnType<FileEventsDto | undefined, Error> =>
    useQuery<FileEventsDto>({
        queryKey: ['file-events', fileUuid, take],
        queryFn: () => getFileEvents(unref(fileUuid) ?? '', take.value),
        enabled: () => !!fileUuid.value,
        refetchInterval: 5000,
        // keeps the loaded events on screen while older ones of the same
        // file load
        placeholderData: (previous, previousQuery) =>
            previousQuery?.queryKey[1] === fileUuid.value
                ? previous
                : undefined,
    });

export const useCategories = (
    uuid: string,
    filter: Ref<string>,
): UseQueryReturnType<CategoriesDto | undefined, Error> => {
    return useQuery<CategoriesDto>({
        queryKey: computed(() => ['categories', uuid, filter]),
        queryFn: () => getCategories(uuid, filter.value),
    });
};

export const useFile = (
    uuid: Ref<string | undefined> | string,
): UseQueryReturnType<FileWithTopicDto | undefined, Error> => {
    return useQuery({
        queryKey: ['file', uuid],
        queryFn: async () => fetchFile(unref(uuid) ?? ''),
        // A new version becomes current only after the worker has read it.
        refetchInterval: (query) =>
            awaitsNewVersion(query.state.data) ? 5000 : false,
        enabled: computed(() => unref(uuid) !== undefined),
    });
};

/**
 * Stored per file version, so it changes only when `versionUuid`, the
 * current version of the file, does.
 */
export const useMcapAttachments = (
    uuid: Ref<string | undefined>,
    versionUuid: Ref<string | undefined>,
    enabled: Ref<boolean>,
): UseQueryReturnType<McapAttachmentsDto | undefined, Error> =>
    useQuery({
        queryKey: ['mcap-attachments', uuid, versionUuid],
        queryFn: async () => fetchMcapAttachments(unref(uuid) ?? ''),
        enabled: computed(() => unref(uuid) !== undefined && enabled.value),
    });

export const useAccessGroup = (
    uuid: Ref<string | undefined> | ComputedRef<string | undefined> | string,
): UseQueryReturnType<AccessGroupDto | undefined, Error> => {
    return useQuery({
        queryKey: computed(() => ['AccessGroup', unref(uuid)]),
        queryFn: async () => {
            const resolvedUuid = unref(uuid);
            if (!resolvedUuid) return undefined as unknown as AccessGroupDto;
            return getAccessGroup(resolvedUuid);
        },
        enabled: computed(() => !!unref(uuid)),
    });
};

export const useAccessCandidates = (
    search: Ref<string>,
): UseQueryReturnType<AccessCandidatesDto | undefined, Error> => {
    return useQuery({
        queryKey: ['accessCandidates', search],
        queryFn: () => searchAccessCandidates(search.value, 10),
        // a retry would only use up more of the email lookups
        retry: (failureCount, error) =>
            !(isAxiosError(error) && error.response?.status === 429) &&
            failureCount < 3,
    });
};

export const useAccessGroupAuditLogs = (
    uuid: Ref<string | undefined> | ComputedRef<string | undefined> | string,
    options?: { enabled?: Ref<boolean> | ComputedRef<boolean> | boolean },
): UseQueryReturnType<AccessGroupAuditLogsDto | undefined, Error> => {
    return useQuery({
        queryKey: computed(() => ['AccessGroupAuditLogs', unref(uuid)]),
        queryFn: async () => {
            const resolvedUuid = unref(uuid);
            if (!resolvedUuid)
                return undefined as unknown as AccessGroupAuditLogsDto;
            return await getAccessGroupAuditLogs(resolvedUuid);
        },
        enabled: computed(
            () => !!unref(uuid) && (unref(options?.enabled) ?? true),
        ),
    });
};

/** Personal API keys read to count the active ones. */
const KEYS_COUNTED = 100;

/**
 * How many of your personal API keys are active. The list puts active keys
 * first, so `more` is set when all keys read are active and others follow.
 */
export const useActivePersonalKeyCount = (): ComputedRef<
    { count: number; more: boolean } | undefined
> => {
    const { data } = useQuery({
        queryKey: ['personal-api-keys', 0, KEYS_COUNTED],
        queryFn: () => getPersonalApiKeys(KEYS_COUNTED, 0),
    });
    return computed(() => {
        if (!data.value) return;
        const count = data.value.data.filter(
            (key) => key.status === PersonalApiKeyStatus.ACTIVE,
        ).length;
        return {
            count,
            more: count === data.value.data.length && data.value.count > count,
        };
    });
};
