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
    });

    return {
        readme: query.data,
        hasReadme: computed(() => !!query.data.value?.content),
        /** True until we know whether the project has a README. */
        isPending: computed(() => !!projectUuid.value && query.isPending.value),
    };
}
