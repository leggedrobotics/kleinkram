import type { MissionsDto } from '@kleinkram/api-dto/types/mission/mission.dto';
import { useQuery } from '@tanstack/vue-query';
import { isAxiosError } from 'axios';
import { useMissionUUID, useProjectUUID } from 'src/hooks/router-hooks';
import ROUTES from 'src/router/routes';
import type { MissionFilters } from 'src/services/mission-filters';
import { missionsOfProjectMinimal } from 'src/services/queries/mission';
import { computed, type ComputedRef, ref } from 'vue';
import type { RouteLocationRaw } from 'vue-router';
import { useRoute } from 'vue-router';

// The API accepts up to 10'000 per request; the minimal list only carries
// uuid and name.
const MAX_MISSIONS = 10_000;

const ORDER_STORAGE_KEY = 'kleinkram.missionOrder';

export interface MissionOrder {
    sortBy: string;
    descending: boolean;
    search: string;
    /** The column filters, as `GET /missions` takes them. */
    filters: MissionFilters;
}

const DEFAULT_ORDER: MissionOrder = {
    sortBy: 'name',
    descending: false,
    search: '',
    filters: {},
};

/**
 * Remembers how the missions table of a project is sorted and filtered, so
 * that stepping between missions follows the list the user came from. Kept
 * per tab (sessionStorage) and per project.
 */
export const rememberMissionOrder = (
    projectUuid: string | undefined,
    order: MissionOrder,
): void => {
    if (!projectUuid) return;
    try {
        sessionStorage.setItem(
            `${ORDER_STORAGE_KEY}.${projectUuid}`,
            JSON.stringify(order),
        );
    } catch {
        // storage unavailable (private mode, blocked): use the default order
    }
};

const readMissionOrder = (projectUuid: string | undefined): MissionOrder => {
    if (!projectUuid) return DEFAULT_ORDER;
    try {
        const raw = sessionStorage.getItem(
            `${ORDER_STORAGE_KEY}.${projectUuid}`,
        );
        if (!raw) return DEFAULT_ORDER;
        const parsed = JSON.parse(raw) as Partial<MissionOrder>;
        // the stored order may lack filters or hold anything JSON can
        const filters: unknown = parsed.filters;
        return {
            sortBy:
                typeof parsed.sortBy === 'string' && parsed.sortBy !== ''
                    ? parsed.sortBy
                    : DEFAULT_ORDER.sortBy,
            descending: parsed.descending === true,
            search: typeof parsed.search === 'string' ? parsed.search : '',
            filters:
                filters !== null &&
                typeof filters === 'object' &&
                !Array.isArray(filters)
                    ? (filters as MissionFilters)
                    : {},
        };
    } catch {
        return DEFAULT_ORDER;
    }
};

/** A request the server rejects as it is, so that asking again won't help. */
const isInvalidRequest = (error: unknown): boolean =>
    isAxiosError(error) &&
    error.response !== undefined &&
    error.response.status >= 400 &&
    error.response.status < 500;

export interface MissionNeighbor {
    uuid: string;
    name: string;
    to: RouteLocationRaw;
}

export interface MissionNeighbors {
    previous: ComputedRef<MissionNeighbor | undefined>;
    next: ComputedRef<MissionNeighbor | undefined>;
    /** 1-based position of the current mission, undefined while loading */
    position: ComputedRef<number | undefined>;
    total: ComputedRef<number | undefined>;
}

/**
 * The whole ordered list. One request carries at most MAX_MISSIONS, so larger
 * projects are fetched page by page.
 */
const fetchOrderedMissions = async (
    projectUuid: string,
    order: MissionOrder,
): Promise<MissionsDto> => {
    const search = order.search ? { name: order.search } : undefined;
    const first = await missionsOfProjectMinimal(
        projectUuid,
        MAX_MISSIONS,
        0,
        order.sortBy,
        order.descending,
        search,
        order.filters,
    );
    const data = [...first.data];
    while (data.length < first.count) {
        const page = await missionsOfProjectMinimal(
            projectUuid,
            MAX_MISSIONS,
            data.length,
            order.sortBy,
            order.descending,
            search,
            order.filters,
        );
        if (page.data.length === 0) break;
        data.push(...page.data);
    }
    return {
        data,
        count: first.count,
        skip: 0,
        take: data.length,
    };
};

/**
 * The tab the mission page shows. Without a tab in the URL the page picks one
 * itself (Mission info with a README, Files otherwise); it publishes that
 * choice here so that stepping to the next mission stays on it.
 */
export const visibleMissionTab = ref('');

/**
 * Previous / next mission of the current project, in the order of the
 * project's missions table (its last sort and search in this tab, by name
 * otherwise). When the current mission is not part of the filtered list, or
 * the filters are no longer valid, the search and filters are dropped. Links are named routes, so they resolve the same with or
 * without a tab segment in the current URL, and keep the current tab.
 */
export const useMissionNeighbors = (): MissionNeighbors => {
    const projectUuid = useProjectUUID();
    const missionUuid = useMissionUUID();
    const route = useRoute();

    const order = computed(() => readMissionOrder(projectUuid.value));

    const { data: ordered, error } = useQuery<MissionsDto>({
        queryKey: ['missions', 'neighbors', projectUuid, order],
        queryFn: () =>
            fetchOrderedMissions(projectUuid.value ?? '', order.value),
        enabled: computed(() => !!projectUuid.value),
        // a stored filter can name a metadata field deleted since: asking
        // again gets the same 400
        retry: (failureCount, failure) =>
            failureCount < 3 && !isInvalidRequest(failure),
    });

    /**
     * The stored search or filters no longer fit the project. Other failures
     * pass, and the list fetched before them stays in use.
     */
    const hasInvalidOrder = computed(() => isInvalidRequest(error.value));

    const isFiltered = computed(
        () =>
            order.value.search !== '' ||
            Object.keys(order.value.filters).length > 0,
    );

    const isOutsideFilter = computed(
        () =>
            isFiltered.value &&
            (hasInvalidOrder.value ||
                (ordered.value !== undefined &&
                    !ordered.value.data.some(
                        (m) => m.uuid === missionUuid.value,
                    ))),
    );

    const unfilteredOrder = computed(() => ({
        ...order.value,
        search: '',
        filters: {},
    }));
    const { data: unfiltered } = useQuery<MissionsDto>({
        queryKey: ['missions', 'neighbors', projectUuid, unfilteredOrder],
        queryFn: () =>
            fetchOrderedMissions(
                projectUuid.value ?? '',
                unfilteredOrder.value,
            ),
        enabled: computed(() => !!projectUuid.value && isOutsideFilter.value),
    });

    const missions = computed(
        () =>
            (isOutsideFilter.value ? unfiltered.value : ordered.value)?.data ??
            [],
    );

    const index = computed(() =>
        missions.value.findIndex((m) => m.uuid === missionUuid.value),
    );

    const neighbor = (offset: number): MissionNeighbor | undefined => {
        if (index.value === -1) return undefined;
        const mission = missions.value[index.value + offset];
        if (!mission) return undefined;
        const requested = route.params.tab;
        const tab =
            typeof requested === 'string' && requested !== ''
                ? requested
                : visibleMissionTab.value;
        return {
            uuid: mission.uuid,
            name: mission.name,
            to: {
                name: ROUTES.FILES.routeName,
                params: {
                    projectUuid: projectUuid.value ?? '',
                    missionUuid: mission.uuid,
                    ...(tab === '' ? {} : { tab }),
                },
            },
        };
    };

    return {
        previous: computed(() => neighbor(-1)),
        next: computed(() => neighbor(1)),
        position: computed(() =>
            index.value === -1 ? undefined : index.value + 1,
        ),
        total: computed(() =>
            index.value === -1 ? undefined : missions.value.length,
        ),
    };
};
