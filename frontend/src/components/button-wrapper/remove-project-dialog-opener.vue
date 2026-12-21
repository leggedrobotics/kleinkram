<template>
    <div v-if="canDelete" class="cursor-pointer" @click="removeProject">
        <slot />
    </div>
</template>

<script setup lang="ts">
import type { AccessGroupDto } from '@kleinkram/api-dto/types/access-control/access-group.dto';
import { useMutation, useQueryClient } from '@tanstack/vue-query';
import { canDeleteProject, usePermissionsQuery } from 'src/hooks/query-hooks';
import { getErrorMessage } from 'src/services/error-handling';
import { removeAccessGroupFromProject } from 'src/services/mutations/access';
import { notify } from 'src/services/notify';
import { computed } from 'vue';

const { accessGroup, projectUUID } = defineProps<{
    accessGroup: AccessGroupDto;
    projectUUID: string;
}>();

const { data: permissions } = usePermissionsQuery();
const canDelete = computed(() =>
    canDeleteProject(projectUUID, permissions.value),
);
const queryClient = useQueryClient();

const removeProject = (): void => {
    if (!canDelete.value) return;
    _removeProject();
};

const { mutate: _removeProject } = useMutation({
    mutationFn: () =>
        removeAccessGroupFromProject(projectUUID, accessGroup.uuid),
    onSuccess: async () => {
        await queryClient.invalidateQueries({
            queryKey: ['AccessGroup', accessGroup.uuid],
        });
        notify.success('Project removed from access group');
    },
    onError: (error: unknown) => {
        notify.error(
            `Error removing project from access group: ${getErrorMessage(error)}`,
            { error },
        );
    },
});
</script>
