import type { MissionsDto } from '@kleinkram/api-dto/types/mission/mission.dto';
import { useQuery } from '@tanstack/vue-query';
import { useMissionUUID, useProjectUUID } from 'src/hooks/router-hooks';
import ROUTES from 'src/router/routes';
import { missionsOfProjectMinimal } from 'src/services/queries/mission';
import { computed, type ComputedRef } from 'vue';
import type { RouteLocationRaw } from 'vue-router';
import { useRoute } from 'vue-router';

// The API accepts up to 10'000 per page; the minimal list only carries
// uuid and name, so even large projects fit in one request.
const MAX_MISSIONS = 10_000;

const ORDER_STORAGE_KEY = 'kleinkram.missionOrder';

export interface MissionOrder {
    sortBy: string;
    descending: boolean;
    search: string;
}

const DEFAULT_ORDER: MissionOrder = {
    sortBy: 'name',
    descending: false,
    search: '',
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
        return {
            sortBy:
                typeof parsed.sortBy === 'string' && parsed.sortBy !== ''
                    ? parsed.sortBy
                    : DEFAULT_ORDER.sortBy,
            descending: parsed.descending === true,
            search: typeof parsed.search === 'string' ? parsed.search : '',
        };
    } catch {
        return DEFAULT_ORDER;
    }
};

export interface MissionNeighbour {
    uuid: string;
    name: string;
    to: RouteLocationRaw;
}

export interface MissionNeighbours {
    previous: ComputedRef<MissionNeighbour | undefined>;
    next: ComputedRef<MissionNeighbour | undefined>;
    /** 1-based position of the current mission, undefined while loading */
    position: ComputedRef<number | undefined>;
    total: ComputedRef<number | undefined>;
}

const fetchOrderedMissions = (
    projectUuid: string,
    order: MissionOrder,
): Promise<MissionsDto> =>
    missionsOfProjectMinimal(
        projectUuid,
        MAX_MISSIONS,
        0,
        order.sortBy,
        order.descending,
        order.search ? { name: order.search } : undefined,
    );

/**
 * Previous / next mission of the current project, in the order of the
 * project's missions table (its last sort and search in this tab, by name
 * otherwise). When the current mission is not part of the filtered list, the
 * search is dropped. Links are named routes, so they resolve the same with or
 * without a tab segment in the current URL, and keep the current tab.
 */
export const useMissionNeighbours = (): MissionNeighbours => {
    const projectUuid = useProjectUUID();
    const missionUuid = useMissionUUID();
    const route = useRoute();

    const order = computed(() => readMissionOrder(projectUuid.value));

    const { data: ordered } = useQuery<MissionsDto>({
        queryKey: ['missions', 'neighbours', projectUuid, order],
        queryFn: () =>
            fetchOrderedMissions(projectUuid.value ?? '', order.value),
        enabled: computed(() => !!projectUuid.value),
    });

    const isOutsideFilter = computed(
        () =>
            order.value.search !== '' &&
            ordered.value !== undefined &&
            !ordered.value.data.some((m) => m.uuid === missionUuid.value),
    );

    const unfilteredOrder = computed(() => ({ ...order.value, search: '' }));
    const { data: unfiltered } = useQuery<MissionsDto>({
        queryKey: ['missions', 'neighbours', projectUuid, unfilteredOrder],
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

    const neighbour = (offset: number): MissionNeighbour | undefined => {
        if (index.value === -1) return undefined;
        const mission = missions.value[index.value + offset];
        if (!mission) return undefined;
        const tab = route.params.tab;
        return {
            uuid: mission.uuid,
            name: mission.name,
            to: {
                name: ROUTES.FILES.routeName,
                params: {
                    projectUuid: projectUuid.value ?? '',
                    missionUuid: mission.uuid,
                    ...(typeof tab === 'string' && tab !== '' ? { tab } : {}),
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
            index.value === -1 ? undefined : missions.value.length,
        ),
    };
};
