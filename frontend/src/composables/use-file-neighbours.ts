import type { FileDto } from '@kleinkram/api-dto/types/file/file.dto';
import {
    DateField,
    FileState,
    FileType,
    HealthStatus,
} from '@kleinkram/shared';
import {
    keepPreviousData,
    type QueryClient,
    useQuery,
    useQueryClient,
} from '@tanstack/vue-query';
import {
    useFileUUID,
    useMissionUUID,
    useProjectUUID,
} from 'src/hooks/router-hooks';
import ROUTES from 'src/router/routes';
import { parseFilterDay } from 'src/services/date-formating';
import {
    fetchFilteredFiles,
    type FilteredFilesConfig,
} from 'src/services/queries/file';
import { computed, type ComputedRef } from 'vue';
import type { RouteLocationRaw } from 'vue-router';

/** What the mission files table lists, without its pagination. */
export interface MissionFileList {
    sortBy: string;
    descending: boolean;
    searchParams: Record<string, string>;
    fileTypes: FileType[];
    categories: string[];
}

const DEFAULT_LIST: MissionFileList = {
    sortBy: 'filename',
    descending: false,
    searchParams: {},
    fileTypes: [],
    categories: [],
};

const LIST_STORAGE_KEY = 'kleinkram.missionFileList';

/**
 * The request behind the mission files table, so the file page can step
 * through the same list the table showed.
 */
export const missionFilesQuery = (
    missionUuid: string,
    list: MissionFileList,
    take: number,
    skip: number,
): FilteredFilesConfig => {
    const search = list.searchParams;
    const split = (value: string | undefined): string[] | undefined =>
        value ? value.split(',') : undefined;
    return {
        missionUUID: missionUuid,
        take,
        skip,
        fileTypes: list.fileTypes,
        filename: search.name ?? '',
        categories: list.categories,
        sort: list.sortBy,
        desc: list.descending,
        health: search.health as HealthStatus | undefined,
        startDate: parseFilterDay(search.startDate),
        endDate: parseFilterDay(search.endDate, true),
        topics: split(search.topics),
        messageDatatypes: split(search.messageDatatypes),
        matchAllTopics: search.matchAllTopics === 'true',
        excludeStates: [FileState.CANCELED],
        dateField:
            search.dateField === DateField.UPLOADED
                ? DateField.UPLOADED
                : undefined,
    };
};

/**
 * Remembers how the files table of a mission is sorted and filtered. Kept per
 * tab (sessionStorage) and per mission.
 */
export const rememberMissionFileList = (
    missionUuid: string | undefined,
    list: MissionFileList,
): void => {
    if (!missionUuid) return;
    try {
        sessionStorage.setItem(
            `${LIST_STORAGE_KEY}.${missionUuid}`,
            JSON.stringify(list),
        );
    } catch {
        // storage unavailable (private mode, blocked): use the default order
    }
};

const readMissionFileList = (
    missionUuid: string | undefined,
): MissionFileList => {
    if (!missionUuid) return DEFAULT_LIST;
    try {
        const raw = sessionStorage.getItem(
            `${LIST_STORAGE_KEY}.${missionUuid}`,
        );
        if (!raw) return DEFAULT_LIST;
        const parsed = JSON.parse(raw) as Partial<MissionFileList>;
        return {
            sortBy:
                typeof parsed.sortBy === 'string' && parsed.sortBy !== ''
                    ? parsed.sortBy
                    : DEFAULT_LIST.sortBy,
            descending: parsed.descending === true,
            searchParams:
                typeof parsed.searchParams === 'object'
                    ? (parsed.searchParams as Record<string, string>)
                    : {},
            fileTypes: Array.isArray(parsed.fileTypes) ? parsed.fileTypes : [],
            categories: Array.isArray(parsed.categories)
                ? parsed.categories
                : [],
        };
    } catch {
        return DEFAULT_LIST;
    }
};

const PAGE_SIZE = 500;

/** Stepping on to the next file reuses the pages read for the one before. */
const PAGE_STALE_MS = 60_000;

interface ListPrefix {
    /** The list up to one file past the current one. */
    files: FileDto[];
    count: number;
    found: boolean;
}

/**
 * Reads the list page by page until it passes the current file: the API has
 * no lightweight file listing, so a large mission is not loaded whole just to
 * find the neighbours of an early file.
 */
const fetchListPrefix = async (
    queryClient: QueryClient,
    missionUuid: string,
    fileUuid: string,
    list: MissionFileList,
): Promise<ListPrefix> => {
    const files: FileDto[] = [];
    let count = 0;
    for (;;) {
        const skip = files.length;
        const page = await queryClient.query({
            queryKey: ['files', 'neighbour-pages', missionUuid, list, skip],
            queryFn: () =>
                fetchFilteredFiles(
                    missionFilesQuery(missionUuid, list, PAGE_SIZE, skip),
                ),
            staleTime: PAGE_STALE_MS,
        });
        count = page.count;
        files.push(...page.data);
        const index = files.findIndex((file) => file.uuid === fileUuid);
        const done = page.data.length === 0 || files.length >= count;
        if ((index !== -1 && index < files.length - 1) || done) {
            return { files, count, found: index !== -1 };
        }
    }
};

export interface FileNeighbour {
    uuid: string;
    name: string;
    to: RouteLocationRaw;
}

export interface FileNeighbours {
    previous: ComputedRef<FileNeighbour | undefined>;
    next: ComputedRef<FileNeighbour | undefined>;
    /** 1-based position of the current file, undefined while loading */
    position: ComputedRef<number | undefined>;
    total: ComputedRef<number | undefined>;
}

/**
 * Previous / next file of the current mission, in the order and with the
 * filters of the mission's files table (its last state in this tab, all files
 * by name otherwise). When the current file is not part of the filtered list,
 * the filters are dropped and the sort kept.
 */
export const useFileNeighbours = (): FileNeighbours => {
    const projectUuid = useProjectUUID();
    const missionUuid = useMissionUUID();
    const fileUuid = useFileUUID();
    const queryClient = useQueryClient();

    const list = computed(() => readMissionFileList(missionUuid.value));

    const fetchNeighbours = async (): Promise<ListPrefix> => {
        const mission = missionUuid.value ?? '';
        const file = fileUuid.value ?? '';
        const filtered = await fetchListPrefix(
            queryClient,
            mission,
            file,
            list.value,
        );
        if (filtered.found) return filtered;
        return fetchListPrefix(queryClient, mission, file, {
            ...DEFAULT_LIST,
            sortBy: list.value.sortBy,
            descending: list.value.descending,
        });
    };

    const { data } = useQuery<ListPrefix>({
        queryKey: ['files', 'neighbours', missionUuid, fileUuid, list],
        queryFn: fetchNeighbours,
        enabled: computed(() => !!missionUuid.value && !!fileUuid.value),
        // the previous file's list usually holds this file too, so the
        // buttons keep working while the next lookup runs
        placeholderData: keepPreviousData,
    });

    const files = computed(() => data.value?.files ?? []);
    const index = computed(() =>
        files.value.findIndex((file) => file.uuid === fileUuid.value),
    );

    const neighbour = (offset: number): FileNeighbour | undefined => {
        if (index.value === -1) return undefined;
        const file = files.value[index.value + offset];
        if (!file) return undefined;
        return {
            uuid: file.uuid,
            name: file.filename,
            to: {
                name: ROUTES.FILE.routeName,
                params: {
                    projectUuid: projectUuid.value ?? '',
                    missionUuid: missionUuid.value ?? '',
                    // eslint-disable-next-line @typescript-eslint/naming-convention
                    file_uuid: file.uuid,
                },
            },
        };
    };

    return {
        previous: computed(() => neighbour(-1)),
        next: computed(() => neighbour(1)),
        position: computed(() =>
            index.value === -1 ? undefined : index.value + 1,
        ),
        total: computed(() =>
            index.value === -1 ? undefined : data.value?.count,
        ),
    };
};
