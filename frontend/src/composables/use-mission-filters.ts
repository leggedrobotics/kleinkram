import type { MetadataTypeDto } from '@kleinkram/api-dto/types/metadata/metadata.dto';
import { useAllMetadataTypes, useHandler } from 'src/hooks/query-hooks';
import { useProjectUUID } from 'src/hooks/router-hooks';
import {
    METADATA_FILTER_PREFIX,
    metadataFilterColumn,
    MISSION_FILTER_COLUMNS,
    parseMissionFilters,
    serializeMissionFilters,
    toApiFilters,
    type FilterableColumn,
    type MissionFilters,
} from 'src/services/mission-filters';
import { computed, type ComputedRef, type WritableComputedRef } from 'vue';

/** The URL query parameter the filters of the missions table are kept in. */
export const MISSION_FILTERS_QUERY_KEY = 'filters';

export interface MissionFilterState {
    /** The filters of the table, kept in the URL. */
    filters: WritableComputedRef<MissionFilters>;
    /** The columns of the current project that can be filtered by. */
    columns: ComputedRef<FilterableColumn[]>;
    /** The filters as `GET /missions` takes them. */
    apiFilters: ComputedRef<MissionFilters>;
    isFiltered: ComputedRef<boolean>;
    /**
     * Whether `apiFilters` is complete. Metadata filters need the project's
     * metadata types, and a request without them would show every mission.
     */
    isReady: ComputedRef<boolean>;
}

/** The column filters of the missions table of the current project. */
export const useMissionFilters = (): MissionFilterState => {
    const handler = useHandler();
    const projectUuid = useProjectUUID();
    const { data: metadataTypes, isPending } = useAllMetadataTypes();

    const projectMetadataTypes = computed<MetadataTypeDto[]>(() =>
        (metadataTypes.value ?? []).filter(
            (type) => type.projectUuid === projectUuid.value,
        ),
    );

    const filters = computed<MissionFilters>({
        get: () =>
            parseMissionFilters(
                handler.value.searchParams[MISSION_FILTERS_QUERY_KEY],
            ),
        set: (value) => {
            handler.value.setSearch({
                ...handler.value.searchParams,
                [MISSION_FILTERS_QUERY_KEY]: serializeMissionFilters(value),
            });
        },
    });

    const columns = computed(() => [
        ...MISSION_FILTER_COLUMNS,
        ...projectMetadataTypes.value.flatMap((type) => {
            const column = metadataFilterColumn(type);
            return column ? [column] : [];
        }),
    ]);

    const apiFilters = computed(() =>
        toApiFilters(filters.value, projectMetadataTypes.value),
    );

    return {
        filters,
        columns,
        apiFilters,
        isFiltered: computed(() => Object.keys(filters.value).length > 0),
        isReady: computed(
            () =>
                !isPending.value ||
                !Object.keys(filters.value).some((key) =>
                    key.startsWith(METADATA_FILTER_PREFIX),
                ),
        ),
    };
};
