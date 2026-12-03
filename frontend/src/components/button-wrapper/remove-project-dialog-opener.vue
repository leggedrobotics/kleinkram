<template>
    <div v-if="canDelete" class="cursor-pointer" @click="removeProject">
        <slot />
    </div>
</template>

<script setup lang="ts">
import type { AccessGroupDto } from '@kleinkram/api-dto/types/access-control/access-group.dto';
import { useMutation, useQueryClient } from '@tanstack/vue-query';
import { Notify } from 'quasar';
import { canDeleteProject, usePermissionsQuery } from 'src/hooks/query-hooks';
import { getErrorMessage } from 'src/services/error-handling';
import { removeAccessGroupFromProject } from 'src/services/mutations/access';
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
        Notify.create({
            message: 'Project removed from access group',
            color: 'positive',
            position: 'bottom',
        });
    },
    onError: (error: unknown) => {
        Notify.create({
            message: `Error removing project from access group: ${getErrorMessage(error)}`,
            color: 'negative',
            position: 'bottom',
        });
    },
});
</script>
