import { FileType } from '@kleinkram/shared';
import { keepPreviousData, useQuery } from '@tanstack/vue-query';
import { useAllMetadataTypes } from 'src/hooks/query-hooks';
import { Filter } from 'src/services/filters/filter-interface';
import { CategoryFilter } from 'src/services/filters/implementations/category-filter';
import { DatatypeFilter } from 'src/services/filters/implementations/datatype-filter';
import {
    EndDateFilter,
    StartDateFilter,
} from 'src/services/filters/implementations/date-filter';
import { FileTypeFilter } from 'src/services/filters/implementations/file-type-filter';
import { FilenameFilter } from 'src/services/filters/implementations/filename-filter';
import { HealthFilter } from 'src/services/filters/implementations/health-filter';
import { TopicFilter } from 'src/services/filters/implementations/topic-filter';
import { getCategories } from 'src/services/queries/categories';
import { filesOfMission } from 'src/services/queries/file';
import { allTopicsNames, allTopicTypes } from 'src/services/queries/topic';
import { CompositeFilterProvider } from 'src/services/suggestions/strategies/composite-filter-provider';
import { KeywordStrategy } from 'src/services/suggestions/strategies/keyword-strategy';
import {
    MetadataTypeOption,
    SuggestionProvider,
} from 'src/services/suggestions/suggestion-types';
import { computed, onScopeDispose, ref, Ref, watch } from 'vue';
import { FilterParserContext } from './use-filter-parser';
import { MissionFilterState } from './use-mission-file-filter';

export interface MissionFileSearchContextData extends FilterParserContext {
    topics: string[];
    datatypes: string[];
    fileTypes: string[];
    filenames: string[];
    availableMetadataTypes: MetadataTypeOption[];
    availableCategories: { name: string; uuid: string; description?: string }[];
    // Compatibility properties
    projects: { name: string; uuid: string }[];
    missions: { name: string; uuid: string }[];
}

const FILENAME_SUGGESTION_LIMIT = 8;

/**
 * The text typed after a trailing `filename:`, or undefined while the input
 * does not end in one.
 */
const typedFilename = (input: string): string | undefined => {
    const match = /(?:^|\s)filename:(?:"([^"]*)"?|([^\s"]*))$/i.exec(input);
    return match ? (match[1] ?? match[2] ?? '') : undefined;
};

export function useMissionFileSearch(
    projectUuid: Ref<string | undefined>,
    missionUuid: Ref<string | undefined>,
    input: Ref<string>,
) {
    // --- Data Fetching ---

    // Topics
    const { data: allTopics } = useQuery<string[]>({
        queryKey: ['topics'],
        queryFn: allTopicsNames,
    });

    // Datatypes
    const { data: allDatatypes } = useQuery<string[]>({
        queryKey: ['topicTypes'],
        queryFn: allTopicTypes,
    });

    // Metadata types
    const { data: allMetadataTypes } = useAllMetadataTypes();

    // Categories (fetched from project)
    const { data: categoriesDto } = useQuery({
        queryKey: ['categories', projectUuid],
        queryFn: () => getCategories(projectUuid.value ?? ''),
        enabled: computed(() => !!projectUuid.value),
    });

    const availableCategories = computed(() => {
        const categories = categoriesDto.value?.data ?? [];
        return categories
            .map((c) => ({ name: c.name, uuid: c.uuid, description: c.name }))
            .toSorted((a, b) => a.name.localeCompare(b.name));
    });

    // FileTypes (Static)
    const allFileTypes = Object.values(FileType).filter(
        (f) => f !== FileType.ALL,
    );

    // Filenames: a mission can hold thousands of files, so the suggestions
    // are searched on the server for what was typed after `filename:`.
    const filenameQuery = ref<string>();
    let filenameTimer: ReturnType<typeof setTimeout> | undefined;
    watch(
        () => typedFilename(input.value),
        (typed) => {
            clearTimeout(filenameTimer);
            filenameTimer = setTimeout(() => {
                filenameQuery.value = typed;
            }, 250);
        },
    );
    onScopeDispose(() => {
        clearTimeout(filenameTimer);
    });

    const { data: filenameMatches } = useQuery({
        queryKey: ['files', missionUuid, 'filenames', filenameQuery],
        queryFn: async () => {
            const matches = await filesOfMission(
                missionUuid.value ?? '',
                FILENAME_SUGGESTION_LIMIT,
                0,
                undefined,
                filenameQuery.value,
            );
            return matches.data.map((file) => file.filename);
        },
        enabled: computed(
            () => !!missionUuid.value && filenameQuery.value !== undefined,
        ),
        placeholderData: keepPreviousData,
    });

    const allFilenames = computed(() => filenameMatches.value ?? []);

    // --- Context Construction ---

    const contextData = computed<MissionFileSearchContextData>(() => ({
        topics: allTopics.value ?? [],
        datatypes: allDatatypes.value ?? [],
        fileTypes: allFileTypes,
        filenames: allFilenames.value,
        availableMetadataTypes:
            allMetadataTypes.value?.map((t) => ({
                name: t.name,
                uuid: t.uuid,
                datatype: t.datatype,
                projectUuid: t.projectUuid,
            })) ?? [],
        availableCategories: availableCategories.value,
        hasProjectSelected: true, // Always true in mission context
        projectUuid: projectUuid.value,
        // Legacy compatibility for FileSearchContextData
        projects: [],
        missions: [],
        missionUuid: undefined, // Already have mission context implicitly, but filter might check this.
        // eslint-disable-next-line @typescript-eslint/no-empty-function
        setProject: () => {},
        // eslint-disable-next-line @typescript-eslint/no-empty-function
        setMission: () => {},
    }));

    // --- Instantiate Filters ---
    const filters: Filter<MissionFilterState, MissionFileSearchContextData>[] =
        [
            // Filename needs to be handled? FilenameFilter handles "filename:foo".
            // Free text "foo" is handled by the parser default.
            new FilenameFilter(),
            new HealthFilter(),
            new CategoryFilter(),
            new TopicFilter() as unknown as Filter<
                MissionFilterState,
                MissionFileSearchContextData
            >,
            new DatatypeFilter() as unknown as Filter<
                MissionFilterState,
                MissionFileSearchContextData
            >,
            new FileTypeFilter() as unknown as Filter<
                MissionFilterState,
                MissionFileSearchContextData
            >,
            new StartDateFilter(),
            new EndDateFilter(),
        ];

    // --- Keyword Strategy (for suggesting filter keywords like "health:", "category:", etc.) ---
    const keywordMap: Record<string, string> = {};
    for (const f of filters) {
        keywordMap[f.label.toUpperCase()] = f.key;
    }

    // Add &topic: variant
    keywordMap.TOPIC_AND = '&topic:';

    const keywordStrategy = new KeywordStrategy<MissionFileSearchContextData>(
        keywordMap,
        {},
    );

    // --- Provider ---
    const provider = new CompositeFilterProvider<MissionFileSearchContextData>([
        keywordStrategy,
        ...(filters as unknown as SuggestionProvider<MissionFileSearchContextData>[]),
    ]);

    return {
        provider,
        filters,
        contextData,
        allTopics,
        allDatatypes,
        allMetadataTypes,
        allFileTypes,
        availableCategories,
    };
}
