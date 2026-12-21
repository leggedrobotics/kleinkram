<template>
    <div>
        <!-- Teleported to the layout root: the drawer is absolutely
             positioned and would otherwise anchor to the tab panel. -->
        <Teleport to=".q-layout">
            <ActionLaunchDrawer
                :open="isRunDrawerOpen"
                :mission-uuids="selectedMissionUuids"
                @close="onClose"
            />
        </Teleport>
        <search-panel
            v-if="selectedMissions.length === 0"
            :class="$q.screen.xs ? 'q-my-md' : 'q-my-lg'"
        >
            <app-search-bar
                v-model="search"
                panel
                placeholder="Search by mission name"
            />
            <template #actions>
                <app-refresh-button @click="refresh" />
                <UploadMissionFolder
                    v-if="!isReadOnlyPublicView"
                    :project-uuid="projectUuid"
                >
                    <q-btn
                        flat
                        dense
                        padding="5px"
                        color="icon-secondary"
                        class="button-border"
                        icon="sym_o_drive_folder_upload"
                        aria-label="Create mission from folder"
                    >
                        <q-tooltip>Create mission from folder</q-tooltip>
                    </q-btn>
                </UploadMissionFolder>
                <create-mission-dialog-opener
                    v-if="!isReadOnlyPublicView"
                    :project-uuid="projectUuid"
                >
                    <app-create-button
                        :label="$q.screen.xs ? 'Create' : 'Create mission'"
                        aria-label="Create mission"
                    />
                </create-mission-dialog-opener>
            </template>
        </search-panel>
        <table-selection-bar
            v-else
            noun="mission"
            replaces-search-panel
            class="missions-selection"
            :class="$q.screen.xs ? 'q-my-md' : 'q-my-lg'"
            :count="selectedMissions.length"
            @clear="deselect"
        >
            <KleinDownloadMissions
                :missions="selectedMissions"
                class="missions-selection__cli"
            />
            <q-btn
                flat
                dense
                padding="6px"
                icon="sym_o_play_arrow"
                color="white"
                @click="openRunDrawer"
            >
                Run action
            </q-btn>

            <q-btn
                v-if="!isReadOnlyPublicView && canDeleteSelectedMissions"
                flat
                dense
                padding="6px"
                icon="sym_o_delete"
                color="white"
                :disable="tooManyToDelete"
                @click="deleteMissions"
            >
                Delete
                <q-tooltip v-if="tooManyToDelete">
                    You can delete up to {{ MAX_MISSIONS_PER_DELETE }} missions
                    at a time
                </q-tooltip>
            </q-btn>
        </table-selection-bar>

        <div>
            <Suspense>
                <template #fallback>
                    <div style="width: 100%; max-width: 550px; height: 67px">
                        <q-skeleton
                            class="q-mr-md q-mb-sm q-mt-sm"
                            style="max-width: 300px; height: 20px"
                        />
                        <q-skeleton
                            class="q-mr-md"
                            style="max-width: 200px; height: 18px"
                        />
                    </div>
                </template>
            </Suspense>
        </div>
        <div>
            <Suspense>
                <explorer-page-mission-table
                    v-model:selected="selectedMissions"
                />
            </Suspense>
        </div>
    </div>
</template>

<script setup lang="ts">
import type { FlatMissionDto } from '@kleinkram/api-dto/types/mission/mission.dto';
import { MAX_MISSIONS_PER_DELETE } from '@kleinkram/shared';
import { useQueryClient } from '@tanstack/vue-query';
import ActionLaunchDrawer from 'components/actions/action-launch-drawer.vue';
import CreateMissionDialogOpener from 'components/button-wrapper/dialog-opener-create-mission.vue';
import KleinDownloadMissions from 'components/cli-links/klein-download-missions.vue';
import AppCreateButton from 'components/common/app-create-button.vue';
import AppRefreshButton from 'components/common/app-refresh-button.vue';
import AppSearchBar from 'components/common/app-search-bar.vue';
import SearchPanel from 'components/common/search-panel.vue';
import TableSelectionBar from 'components/common/table-selection-bar.vue';
import ExplorerPageMissionTable from 'components/explorer-page/explorer-page-mission-table.vue';
import UploadMissionFolder from 'components/upload-mission-folder.vue';
import { useQuasar } from 'quasar';
import { usePublicReadOnlyView } from 'src/composables/use-public-read-only-view';
import DeleteMissionDialog from 'src/dialogs/delete-mission-dialog.vue';
import {
    canDeleteMission,
    useHandler,
    usePermissionsQuery,
} from 'src/hooks/query-hooks';
import { useProjectUUID } from 'src/hooks/router-hooks';
import { computed, ref, Ref } from 'vue';

const queryClient = useQueryClient();
const handler = useHandler();
const $q = useQuasar();
const projectUuid = useProjectUUID();
const isRunDrawerOpen = ref(false);

const { data: permissions } = usePermissionsQuery();

// Deleting missions needs DELETE rights on each (CanDeleteMissions in the backend).
const canDeleteSelectedMissions = computed(() =>
    selectedMissions.value.every((m) =>
        canDeleteMission(m.uuid, projectUuid.value, permissions.value),
    ),
);
const isReadOnlyPublicView = usePublicReadOnlyView(projectUuid);

const onClose = (): void => {
    isRunDrawerOpen.value = false;
};

const tooManyToDelete = computed(
    () => selectedMissions.value.length > MAX_MISSIONS_PER_DELETE,
);

const deleteMissions = (): void => {
    if (selectedMissions.value.length === 0 || tooManyToDelete.value) return;
    $q.dialog({
        component: DeleteMissionDialog,
        componentProps: {
            missions: [...selectedMissions.value],
        },
    }).onOk(() => {
        deselect();
    });
};

const selectedMissions: Ref<FlatMissionDto[]> = ref([]);

const search = computed({
    get: () => handler.value.searchParams.name,
    set: (value: string) => {
        handler.value.setSearch({ name: value });
    },
});

const selectedMissionUuids = computed(() => {
    return selectedMissions.value.map((mission) => mission.uuid);
});

async function refresh(): Promise<void> {
    await queryClient.invalidateQueries({
        queryKey: ['missions'],
    });
}

function deselect(): void {
    selectedMissions.value = [];
}

function openRunDrawer(): void {
    isRunDrawerOpen.value = true;
}
</script>

<style scoped>
.missions-selection__cli {
    max-width: 400px;
}

/* Below 1024px the CLI command gets a row of its own in the selection bar. */
@media (max-width: 1023px) {
    .missions-selection__cli {
        flex: 1 0 100%;
        max-width: 100%;
    }
}
</style>
