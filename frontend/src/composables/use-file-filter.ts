import { DateField, FileType, HealthStatus } from '@kleinkram/shared';
import { useQuery } from '@tanstack/vue-query';
import { useHandler } from 'src/hooks/query-hooks';
import { parseFilterDay } from 'src/services/date-formating';
import { allTopicsNames, allTopicTypes } from 'src/services/queries/topic';
import { FileTypeOption } from 'src/types/file-type-option';
import { computed, reactive, ref, watch } from 'vue';

export interface FilterState {
    filter: string;
    /** Local day `dd.mm.yyyy` the date range starts on, empty for none */
    startDates: string;
    /** Local day the date range ends on, empty for none */
    endDates: string;
    /** The time the date range applies to */
    dateField: DateField;
    selectedTopics: string[];
    selectedDatatypes: string[];
    matchAllTopics: boolean;
    fileTypeFilter: FileTypeOption[] | undefined;
    metadataFilter: Record<string, { name: string; value: string }>;
    health: HealthStatus | undefined;
}

export const DEFAULT_STATE = (): FilterState => {
    const allFileTypes = Object.values(FileType)
        .filter((t) => t !== FileType.ALL)
        .map((name) => ({
            name,
            value: true,
        }));

    return {
        filter: '',
        // no bounds: a range would leave out files without a recording time
        startDates: '',
        endDates: '',
        dateField: DateField.RECORDED,
        selectedTopics: [],
        selectedDatatypes: [],
        matchAllTopics: false,
        fileTypeFilter: allFileTypes,
        metadataFilter: {},
        health: undefined,
    };
};

export function useFileFilter() {
    const handler = useHandler();

    const defaultState = DEFAULT_STATE();

    // Sync from URL (handler) if present
    if (handler.value.searchParams.name) {
        defaultState.filter = handler.value.searchParams.name;
    }
    if (handler.value.searchParams.startDate) {
        defaultState.startDates = handler.value.searchParams.startDate;
    }
    if (handler.value.searchParams.endDate) {
        defaultState.endDates = handler.value.searchParams.endDate;
    }
    if (handler.value.searchParams.dateField === DateField.UPLOADED) {
        defaultState.dateField = DateField.UPLOADED;
    }

    // Sync FileTypes
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    if (handler.value.fileTypes && defaultState.fileTypeFilter) {
        const activeTypes = new Set(handler.value.fileTypes);
        defaultState.fileTypeFilter = defaultState.fileTypeFilter.map((ft) => ({
            ...ft,
            value: activeTypes.has(ft.name as FileType),
        }));
    }

    const state = reactive<FilterState>(defaultState);

    // -- Queries for Options --
    const { data: allTopics } = useQuery<string[]>({
        queryKey: ['topics'],
        queryFn: allTopicsNames,
    });

    const { data: allDatatypes } = useQuery<string[]>({
        queryKey: ['topicTypes'],
        queryFn: allTopicTypes,
    });

    // -- Computed --
    const startDate = computed(() => parseFilterDay(state.startDates));
    const endDate = computed(() => parseFilterDay(state.endDates, true));

    const selectedFileTypesFilter = computed<FileType[]>(() => {
        const list = state.fileTypeFilter ?? [];
        return list
            .filter((option) => option.value)
            .map((option) => option.name) as FileType[];
    });

    const metadataFilterQuery = computed(() => {
        const query: Record<string, string> = {};
        for (const key of Object.keys(state.metadataFilter)) {
            const value = state.metadataFilter[key]?.value;

            if (value === undefined || value === '') continue;
            query[key] = value;
        }
        return query;
    });

    // -- Actions --
    function resetStartDate(): void {
        const defaultS = DEFAULT_STATE();
        state.startDates = defaultS.startDates;
    }

    function resetEndDate(): void {
        const defaultS = DEFAULT_STATE();
        state.endDates = defaultS.endDates;
    }

    function resetFilter(): void {
        handler.value.setProjectUUID(undefined);
        handler.value.setMissionUUID(undefined);
        handler.value.setSearch({ name: '' });

        // Preserve fileTypeFilter structure if it exists, just selecting all
        const currentFileTypes = state.fileTypeFilter;

        Object.assign(state, DEFAULT_STATE());

        if (currentFileTypes) {
            state.fileTypeFilter = currentFileTypes.map((it) => ({
                ...it,
                value: true,
            }));
        }
    }

    function useAndTopicFilter(): void {
        state.matchAllTopics = true;
    }

    function useOrTopicFilter(): void {
        state.matchAllTopics = false;
    }

    // -- Debounce Logic --
    const debouncedFilter = ref(state.filter);
    let timeout: ReturnType<typeof setTimeout>;

    watch(
        () => state.filter,
        (value: string) => {
            clearTimeout(timeout);
            timeout = setTimeout(() => {
                debouncedFilter.value = value;
            }, 300);
        },
    );

    return {
        state,
        startDate,
        endDate,
        selectedFileTypesFilter,
        metadataFilterQuery,
        debouncedFilter,
        allTopics,
        allDatatypes,
        resetStartDate,
        resetEndDate,
        resetFilter,
        useAndTopicFilter,
        useOrTopicFilter,
    };
}
