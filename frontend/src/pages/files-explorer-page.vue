<template>
    <div>
        <PageErrorState
            v-if="loadError"
            :error="loadError"
            resource="mission"
            :back-to="backTo.to"
            :back-label="backTo.label"
            :is-retrying="isRefetching"
            :retry="refetch"
        />
        <title-section v-else :title="mission?.name">
            <!--
                On phones the chip does not fit next to the (already
                ellipsized) mission name, so it is rendered underneath the
                title instead of beside it.
            -->
            <template v-if="mission" #[metadataChipSlot]>
                <div class="q-shrink row no-wrap items-center" style="gap: 8px">
                    <q-btn
                        v-if="metadataFieldCount > 0"
                        unelevated
                        no-caps
                        dense
                        class="bg-grey-2 text-grey-9 q-px-sm"
                        style="
                            font-size: 12px;
                            font-weight: 500;
                            border-radius: 4px;
                            min-height: 24px;
                            padding-top: 2px;
                            padding-bottom: 2px;
                        "
                        @click="openMetadataDrawer"
                    >
                        <span
                            class="text-center col items-center justify-center row"
                        >
                            <q-icon
                                name="sym_o_sell"
                                size="14px"
                                class="q-mr-xs"
                            />
                            <span>
                                {{ mission.metadata.length }} of
                                {{ metadataFieldCount }} metadata fields
                            </span>
                        </span>
                    </q-btn>
                    <my-access-chip
                        :project-uuid="projectUuid"
                        :mission-uuid="missionUuid"
                    />
                </div>
            </template>

            <template #buttons>
                <button-group>
                    <q-btn
                        v-if="mission"
                        class="button-border"
                        flat
                        style="height: 100%"
                        color="primary"
                        icon="sym_o_sell"
                        label="Metadata"
                        @click="openMetadataDrawer"
                    >
                    </q-btn>

                    <q-btn
                        aria-label="Mission actions"
                        icon="sym_o_more_vert"
                        class="button-border"
                        flat
                        style="height: 100%"
                        color="primary"
                    >
                        <q-tooltip> More Actions</q-tooltip>

                        <q-menu v-if="mission" auto-close style="width: 320px">
                            <q-list>
                                <klein-download-mission
                                    v-if="mission"
                                    :mission="mission"
                                />
                                <q-separator class="q-ma-sm" />
                                <MoveMissionDialogOpener
                                    v-if="mission"
                                    :mission="mission"
                                >
                                    <q-item v-close-popup clickable>
                                        <q-item-section avatar>
                                            <q-icon name="sym_o_move_down" />
                                        </q-item-section>
                                        <q-item-section> Move </q-item-section>
                                    </q-item>
                                </MoveMissionDialogOpener>

                                <q-item v-close-popup clickable disable>
                                    <q-item-section avatar>
                                        <q-icon name="sym_o_lock" />
                                    </q-item-section>
                                    <q-item-section>
                                        <q-item-section>
                                            Manage access
                                        </q-item-section>
                                    </q-item-section>
                                    <q-tooltip>
                                        Manage Access on Mission Level is not
                                        supported yet
                                    </q-tooltip>
                                </q-item>

                                <EditMissionDialogOpener
                                    v-if="mission"
                                    :mission="mission"
                                >
                                    <q-item v-close-popup clickable>
                                        <q-item-section avatar>
                                            <q-icon name="sym_o_edit" />
                                        </q-item-section>
                                        <q-item-section>
                                            <q-item-section>
                                                Edit
                                            </q-item-section>
                                        </q-item-section>
                                    </q-item>
                                </EditMissionDialogOpener>

                                <q-item
                                    v-ripple
                                    clickable
                                    @click="copyMissionUuidToClipboard"
                                >
                                    <q-item-section avatar>
                                        <q-icon name="sym_o_fingerprint" />
                                    </q-item-section>
                                    <q-item-section> Copy UUID</q-item-section>
                                </q-item>

                                <q-separator />

                                <delete-mission-dialog-opener
                                    v-if="mission"
                                    :mission="mission"
                                >
                                    <q-item
                                        v-close-popup
                                        clickable
                                        style="color: red"
                                    >
                                        <q-item-section avatar>
                                            <q-icon name="sym_o_delete" />
                                        </q-item-section>
                                        <q-item-section>
                                            <q-item-section>
                                                Delete
                                            </q-item-section>
                                        </q-item-section>
                                    </q-item>
                                </delete-mission-dialog-opener>
                            </q-list>
                        </q-menu>
                    </q-btn>
                </button-group>
            </template>

            <template #tabs>
                <q-tabs
                    v-model="activeTab"
                    align="left"
                    active-color="primary"
                    dense
                    class="text-grey"
                >
                    <q-tab
                        name="info"
                        label="Mission Info"
                        :disable="!isInfoAvailable"
                        :style="isInfoAvailable ? 'color: #222' : undefined"
                    >
                        <q-tooltip
                            v-if="!isInfoAvailable && !isReadmeLookupPending"
                        >
                            This mission has no README
                        </q-tooltip>
                    </q-tab>
                    <q-tab name="files" label="Files" style="color: #222" />
                    <q-tab
                        name="actions"
                        label="Action Executions"
                        style="color: #222"
                    />
                    <q-tab
                        v-if="isPreviewEnabled"
                        name="preview"
                        label="Preview"
                        style="color: #222"
                    />
                </q-tabs>
            </template>
        </title-section>

        <div
            v-if="!loadError && (!activeTab || !mission)"
            class="row justify-center q-mt-xl text-grey-7"
        >
            <q-spinner-dots size="2em" />
        </div>

        <q-tab-panels
            v-else-if="!loadError"
            v-model="activeTab"
            class="q-mt-lg"
            style="background: transparent"
        >
            <q-tab-panel name="info" class="q-pa-none">
                <!-- keyed: an edit must never end up in another mission -->
                <MissionInfo
                    :key="missionUuid ?? ''"
                    :readme="readme"
                    :can-edit="canEditReadme"
                    @editing="setEditingReadme"
                />
            </q-tab-panel>

            <q-tab-panel name="files" class="q-pa-none">
                <MissionFiles />
            </q-tab-panel>

            <q-tab-panel name="actions" class="q-pa-none">
                <MissionActions />
            </q-tab-panel>

            <q-tab-panel
                v-if="isPreviewEnabled"
                name="preview"
                class="q-pa-none"
            >
                <!-- keyed: moving to another mission starts a fresh preview -->
                <MissionPreview :key="missionUuid" />
            </q-tab-panel>
        </q-tab-panels>

        <MissionMetadataDrawer
            v-if="mission"
            v-model:open="isMetadataDrawerOpen"
            :mission="mission"
        />
    </div>
</template>

<script setup lang="ts">
import DeleteMissionDialogOpener from 'components/button-wrapper/delete-mission-dialog-opener.vue';
import EditMissionDialogOpener from 'components/button-wrapper/edit-mission-dialog-opener.vue';
import MoveMissionDialogOpener from 'components/button-wrapper/move-mission-dialog-pener.vue';
import ButtonGroup from 'components/buttons/button-group.vue';
import KleinDownloadMission from 'components/cli-links/klein-download-mission.vue';
import PageErrorState from 'components/common/page-error-state.vue';
import MissionActions from 'components/explorer-page/mission-actions.vue';
import MissionFiles from 'components/explorer-page/mission-files.vue';
import MissionInfo from 'components/explorer-page/mission-info.vue';
import MissionMetadataDrawer from 'components/explorer-page/mission-metadata-drawer.vue';
import MissionPreview from 'components/explorer-page/mission-preview.vue';
import MyAccessChip from 'components/my-access/my-access-chip.vue';
import TitleSection from 'components/title-section.vue';
import { copyToClipboard, useQuasar } from 'quasar';
import { useFoxglovePreviewEnabled } from 'src/composables/use-foxglove-preview';
import { visibleMissionTab } from 'src/composables/use-mission-neighbours';
import { useMissionReadme } from 'src/composables/use-mission-readme';
import {
    canModifyMission,
    useMission,
    usePermissionsQuery,
    useProjectQuery,
} from 'src/hooks/query-hooks';
import { useMissionUUID, useProjectUUID } from 'src/hooks/router-hooks';
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

const $router = useRouter();
const $route = useRoute();
const $q = useQuasar();

const missionUuid = useMissionUUID();
const projectUuid = useProjectUUID();
const { isEnabled: isPreviewEnabled, isDisabled: isPreviewDisabled } =
    useFoxglovePreviewEnabled(missionUuid);

// A bookmarked preview of a project (or instance) that turned it off opens
// the file list instead.
watch(
    [isPreviewDisabled, () => $route.params.tab],
    ([disabled, tab]) => {
        if (!disabled || tab !== 'preview') return;
        void $router.replace({
            params: { ...$route.params, tab: 'files' },
            query: {},
        });
    },
    { immediate: true },
);

const isMetadataDrawerOpen = ref(false);

/**
 * The metadata chip sits next to the title on wider screens and moves below
 * it on phones, where the title row has no room left.
 */
const metadataChipSlot = computed<'subtitle' | 'titleAppend'>(() =>
    $q.screen.xs ? 'subtitle' : 'titleAppend',
);

const openMetadataDrawer = () => {
    isMetadataDrawerOpen.value = true;
};

const { readme, isLookupPending: isReadmeLookupPending } =
    useMissionReadme(missionUuid);

const { data: permissions } = usePermissionsQuery();
const canEditReadme = computed(() =>
    canModifyMission(missionUuid.value, projectUuid.value, permissions.value),
);
/** Without a README, the tab is where those who may can add one. */
const isInfoAvailable = computed(() => !!readme.value || canEditReadme.value);
/**
 * An open editor keeps Mission Info on screen, even if the README is deleted
 * meanwhile: a refresh must never take away unsaved text.
 */
const isEditingReadme = ref(false);
function setEditingReadme(value: boolean): void {
    isEditingReadme.value = value;
}

/**
 * Without a tab in the URL the mission opens on its README, or on the file
 * list when it has none. Until the lookup answers there is no tab to show,
 * which renders a spinner instead of flashing the files first.
 */
const activeTab = computed({
    get: (): string => {
        const requested = $route.params.tab as string | undefined;
        if (requested && requested !== 'info') return requested;
        if (isEditingReadme.value) return 'info';
        // Query parameters only come from the file list (filters, paging,
        // sorting). A link carrying them is a saved file view, so it opens
        // on Files; showing Mission Info first would drop them on the way.
        if (!requested && Object.keys($route.query).length > 0) return 'files';
        if (isReadmeLookupPending.value) return '';
        const showInfo = requested ? isInfoAvailable.value : !!readme.value;
        return showInfo ? 'info' : 'files';
    },
    set: (value: string) => {
        void $router.replace({
            params: { ...$route.params, tab: value },
            query: {}, // Clear query on tab switch to avoid pollution
        });
    },
});

// lets the mission stepper in the breadcrumbs keep this tab
watch(
    activeTab,
    (tab) => {
        visibleMissionTab.value = tab;
    },
    { immediate: true },
);
onBeforeUnmount(() => {
    visibleMissionTab.value = '';
});

const {
    data: mission,
    error: missionError,
    isRefetching,
    refetch,
} = useMission(missionUuid);

/** A failed refresh keeps the mission on screen, only a failed load does not. */
const loadError = computed(() =>
    mission.value === undefined ? missionError.value : null,
);

// loaded by the breadcrumbs as well; the way back if the mission is gone
const { data: project } = useProjectQuery(projectUuid);
const metadataFieldCount = computed(
    () => project.value?.metadataTypes.length ?? 0,
);
const backTo = computed(() =>
    project.value && projectUuid.value
        ? {
              to: {
                  name: 'MissionsPage',
                  params: { projectUuid: projectUuid.value },
              },
              label: project.value.name,
          }
        : { to: { name: 'ProjectsPage' }, label: 'All projects' },
);

const copyMissionUuidToClipboard = async (): Promise<void> => {
    await copyToClipboard(missionUuid.value ?? '');
};
</script>

<style scoped>
.button-border:hover {
    border-color: #8d8d8d;
}
</style>
