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
        <div
            v-if="selectedMissions.length === 0"
            class="missions-toolbar"
            :class="$q.screen.xs ? 'q-my-md' : 'q-my-lg'"
        >
            <div class="missions-toolbar__search">
                <app-search-bar
                    v-model="search"
                    placeholder="Search by mission name"
                />
            </div>

            <div class="missions-toolbar__actions">
                <app-refresh-button @click="refresh" />
                <UploadMissionFolder
                    v-if="!isReadOnlyPublicView"
                    :project-uuid="projectUuid"
                >
                    <q-btn
                        flat
                        style="height: 100%; min-height: 40px"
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
            </div>
        </div>
        <table-selection-bar
            v-else
            noun="mission"
            class="missions-selection"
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
                :disable="
                    selectedMissions.length !== 1 ||
                    (selectedMissions.length === 1 &&
                        (selectedMissions[0]?.filesCount ?? 0) > 0)
                "
                @click="deleteMission"
            >
                Delete
                <q-tooltip v-if="selectedMissions.length !== 1">
                    You can only delete one mission at a time
                </q-tooltip>

                <q-tooltip
                    v-if="
                        selectedMissions.length === 1 &&
                        (selectedMissions[0]?.filesCount ?? 0) > 0
                    "
                >
                    You cannot delete missions with files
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
import { useQueryClient } from '@tanstack/vue-query';
import ActionLaunchDrawer from 'components/actions/action-launch-drawer.vue';
import CreateMissionDialogOpener from 'components/button-wrapper/dialog-opener-create-mission.vue';
import KleinDownloadMissions from 'components/cli-links/klein-download-missions.vue';
import AppCreateButton from 'components/common/app-create-button.vue';
import AppRefreshButton from 'components/common/app-refresh-button.vue';
import AppSearchBar from 'components/common/app-search-bar.vue';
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
import { notify } from 'src/services/notify';
import { computed, ref, Ref } from 'vue';

const queryClient = useQueryClient();
const handler = useHandler();
const $q = useQuasar();
const projectUuid = useProjectUUID();
const isRunDrawerOpen = ref(false);

const { data: permissions } = usePermissionsQuery();

// Deleting a mission needs DELETE rights (CanDeleteMission in the backend).
const canDeleteSelectedMissions = computed(() =>
    selectedMissions.value.every((m) =>
        canDeleteMission(m.uuid, projectUuid.value, permissions.value),
    ),
);
const isReadOnlyPublicView = usePublicReadOnlyView(projectUuid);

const onClose = (): void => {
    isRunDrawerOpen.value = false;
};

const deleteMission = (): void => {
    const mission = selectedMissions.value[0];

    if (mission === undefined) {
        notify.error('Please select a mission to delete');
        return;
    }

    $q.dialog({
        component: DeleteMissionDialog,
        componentProps: {
            missionUuid: mission.uuid,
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
/*
 * Desktop keeps the original single row: heading on the left, search and the
 * action buttons on the right.
 */
.missions-toolbar {
    display: flex;
    align-items: center;
    gap: 10px;
}

.missions-toolbar__search {
    margin-right: auto;
}

.missions-toolbar__actions {
    display: flex;
    align-items: center;
    gap: 10px;
}

.missions-selection__cli {
    max-width: 400px;
}

/*
 * Below 1024px the heading, the search field and the buttons each get their
 * own row and the buttons keep comfortable touch targets.
 */
@media (max-width: 1023px) {
    .missions-toolbar {
        flex-wrap: wrap;
        gap: 8px;
    }

    .missions-toolbar__search {
        flex: 1 0 100%;
        min-width: 0;
    }

    .missions-toolbar__actions {
        flex-wrap: wrap;
        gap: 8px;
    }

    .missions-toolbar__actions :deep(.q-btn) {
        min-height: 40px;
        min-width: 40px;
    }

    .missions-toolbar__search :deep(.q-field .q-field__control),
    .missions-toolbar__search :deep(.q-field .q-field__marginal) {
        height: 40px;
        min-height: 40px;
    }

    /*
     * The selection bar stacks: the counter above the wrapped actions. The
     * horizontal inset moves from margin/padding-left to symmetric padding so
     * a full-width row cannot push the page into horizontal scrolling.
     */
    .missions-selection__cli {
        flex: 1 0 100%;
        max-width: 100%;
    }
}
</style>
