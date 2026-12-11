<template>
    <search-panel>
        <template v-if="scope !== undefined" #start>
            <project-scope-selector v-model="scope" class="bg-white" />
        </template>

        <app-search-bar
            v-model="search"
            panel
            placeholder="Search by project name"
        />

        <template #actions>
            <app-refresh-button @click="resetCache" />

            <dialog-opener-create-project>
                <app-create-button
                    :label="$q.screen.xs ? 'Create' : 'Create project'"
                    aria-label="Create project"
                />
            </dialog-opener-create-project>
        </template>
    </search-panel>
</template>

<script setup lang="ts">
import { useQueryClient } from '@tanstack/vue-query';
import DialogOpenerCreateProject from 'components/button-wrapper/dialog-opener-create-project.vue';
import AppCreateButton from 'components/common/app-create-button.vue';
import AppRefreshButton from 'components/common/app-refresh-button.vue';
import AppSearchBar from 'components/common/app-search-bar.vue';
import SearchPanel from 'components/common/search-panel.vue';
import ProjectScopeSelector from 'components/explorer-page/project-scope-selector.vue';
import { useHandler } from 'src/hooks/query-hooks';
import type { ProjectScope } from 'src/types/project-scope';
import { ref, watch } from 'vue';

const scope = defineModel<ProjectScope>();
const queryClient = useQueryClient();
const handler = useHandler();

const search = ref(handler.value.searchParams.name);

async function resetCache(): Promise<void> {
    await queryClient.invalidateQueries({ queryKey: ['projects'] });
}

watch([scope, search], () => {
    // `setSearch` only resets the pagination when the search text itself
    // changed, so switching scope on a later page would otherwise keep the old
    // offset and show an empty list (most visible with the short starred
    // list).
    handler.value.setPage(1);
    handler.value.setSearch({ name: search.value ?? '' });
    // TODO: fix that we need a timeout here!!!
    setTimeout(() => {
        resetCache().catch(() => ({}));
    });
});
</script>
