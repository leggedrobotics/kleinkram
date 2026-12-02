import { useQuery } from '@tanstack/vue-query';
import { getProjectReadme } from 'src/services/queries/project';
import { computed, Ref } from 'vue';

export const projectReadmeKey = (
    projectUuid: string | undefined,
): (string | undefined)[] => ['project', projectUuid, 'readme'];

/** The README of a project. */
export function useProjectReadme(projectUuid: Ref<string | undefined>) {
    const query = useQuery({
        queryKey: computed(() => projectReadmeKey(projectUuid.value)),
        queryFn: () => getProjectReadme(projectUuid.value ?? ''),
        enabled: computed(() => !!projectUuid.value),
        // the project page waits for it to pick a tab
        retry: 1,
        // there is a button for it
        retryOnMount: false,
    });

    return {
        readme: query.data,
        hasReadme: computed(() => !!query.data.value?.content),
        /** True until we know whether the project has a README. */
        isPending: computed(
            () => !!projectUuid.value && !query.isFetched.value,
        ),
        /** Could not be loaded, which does not mean that there is none. */
        // not isLoadingError, which is false again during a retry
        hasError: computed(
            () => query.isFetched.value && query.data.value === undefined,
        ),
        isRetrying: query.isFetching,
        retry: async (): Promise<void> => {
            await query.refetch();
        },
    };
}
