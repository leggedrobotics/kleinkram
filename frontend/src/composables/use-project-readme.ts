import type { ProjectReadmeDto } from '@kleinkram/api-dto/types/project/project-readme.dto';
import { useQuery } from '@tanstack/vue-query';
import { shouldRetryQuery } from 'src/services/error-handling';
import { getProjectReadme } from 'src/services/queries/project';
import { Readme } from 'src/types/readme';
import { computed, Ref } from 'vue';

export const projectReadmeKey = (
    projectUuid: string | undefined,
): (string | undefined)[] => ['project', projectUuid, 'readme'];

const toReadme = (dto: ProjectReadmeDto | undefined): Readme | undefined => {
    if (!dto?.content) return undefined;
    return {
        content: dto.content,
        version: dto.version,
        truncated: false,
        updatedAt: dto.updatedAt ?? undefined,
        updatedBy: dto.updatedBy?.name,
    };
};

/** The README of a project. */
export function useProjectReadme(projectUuid: Ref<string | undefined>) {
    const query = useQuery({
        queryKey: computed(() => projectReadmeKey(projectUuid.value)),
        queryFn: () => getProjectReadme(projectUuid.value ?? ''),
        enabled: computed(() => !!projectUuid.value),
        // the project page waits for it to pick a tab: one retry, and none
        // for an answer that would only come back the same (403, 404)
        retry: (failureCount, error) =>
            failureCount < 1 && shouldRetryQuery(failureCount, error),
        // there is a button for it
        retryOnMount: false,
    });

    return {
        /** Undefined while loading or if the project has none. */
        readme: computed(() => toReadme(query.data.value)),
        /** True until we know whether the project has a README. */
        isPending: computed(
            () => !!projectUuid.value && !query.isFetched.value,
        ),
        /** Could not be loaded, which does not mean that there is none. */
        // not isLoadingError, which is false again during a retry
        hasError: computed(
            () => query.isFetched.value && query.data.value === undefined,
        ),
        /** What the last load failed with. */
        error: query.error,
        isRetrying: query.isFetching,
        retry: async (): Promise<void> => {
            await query.refetch();
        },
        refetch: async (): Promise<Readme | undefined> => {
            const { data } = await query.refetch({ throwOnError: true });
            return toReadme(data);
        },
    };
}
