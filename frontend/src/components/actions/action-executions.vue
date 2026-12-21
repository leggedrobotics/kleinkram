<template>
    <div class="column q-gutter-y-md">
        <search-panel>
            <template #start>
                <ScopeSelector
                    :layout="$q.screen.lt.md ? 'column' : 'row'"
                    mode="filter"
                    :show-labels="false"
                    project-placeholder="All projects"
                    mission-placeholder="All missions"
                    :select-width="$q.screen.lt.md ? undefined : '220px'"
                    bg-color="white"
                />
            </template>

            <AppSearchBar
                v-model="searchName"
                panel
                placeholder="Search by action name"
            />

            <template #actions>
                <app-refresh-button @click="refetchData" />
            </template>
        </search-panel>

        <ActionsTable :handler="handler" />
    </div>
</template>

<script setup lang="ts">
import { useQueryClient } from '@tanstack/vue-query';
import ActionsTable from 'components/actions/actions-table.vue';
import AppRefreshButton from 'components/common/app-refresh-button.vue';
import AppSearchBar from 'components/common/app-search-bar.vue';
import SearchPanel from 'components/common/search-panel.vue';
import { actionKeys } from 'src/api/keys/action-keys';
import { useHandler } from 'src/hooks/query-hooks';
import { computed } from 'vue';

import ScopeSelector from 'components/common/scope-selector.vue';

const handler = useHandler();
const queryClient = useQueryClient();

const searchName = computed({
    get: () => handler.value.searchParams.name ?? null,
    set: (value) => {
        handler.value.setSearch({ name: value ?? '' });
    },
});

const refetchData = async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: actionKeys.all });
};
</script>
