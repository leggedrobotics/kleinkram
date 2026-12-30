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
            <template v-if="mission && !isPhone" #titleAppend>
                <mission-title-chips
                    :mission="mission"
                    :metadata-field-count="metadataFieldCount"
                    @open-metadata="openMetadataDrawer"
                />
            </template>
            <template v-if="mission" #subtitle>
                <mission-title-chips
                    v-if="isPhone"
                    class="q-mb-md"
                    :mission="mission"
                    :metadata-field-count="metadataFieldCount"
                    @open-metadata="openMetadataDrawer"
                />
                <mission-header-facts :mission="mission" />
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
                        <q-tooltip> More actions</q-tooltip>

                        <action-menu v-if="mission">
                            <klein-download-mission :mission="mission" />
                            <q-separator />
                            <menu-item
                                icon="sym_o_fingerprint"
                                label="Copy UUID"
                                @click="copyMissionUuidToClipboard"
                            />
                            <create-api-key-dialog-opener
                                v-if="!isReadOnlyPublicView"
                                :scope-to="{
                                    kind: 'mission',
                                    uuid: mission.uuid,
                                    name: mission.name,
                                    projectName: mission.project.name,
                                }"
                            >
                                <menu-item
                                    icon="sym_o_key"
                                    label="Create API key"
                                />
                            </create-api-key-dialog-opener>
                            <q-separator />
                            <EditMissionDialogOpener :mission="mission">
                                <menu-item icon="sym_o_edit" label="Edit" />
                            </EditMissionDialogOpener>
                            <MoveMissionDialogOpener :mission="mission">
                                <menu-item
                                    icon="sym_o_move_down"
                                    label="Move"
                                />
                            </MoveMissionDialogOpener>
                            <q-separator />
                            <delete-mission-dialog-opener :mission="mission">
                                <menu-item
                                    icon="sym_o_delete"
                                    label="Delete"
                                    negative
                                />
                            </delete-mission-dialog-opener>
                        </action-menu>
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
                        label="Mission info"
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
                        label="Action executions"
                        style="color: #222"
                    />
                    <q-tab
                        v-if="isPreviewEnabled"
                        name="preview"
                        label="Preview"
                        style="color: #222"
                    />
                    <q-tab
                        v-if="canReadAuditLog"
                        name="audit-log"
                        label="Audit log"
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

            <q-tab-panel
                v-if="canReadAuditLog && missionUuid"
                name="audit-log"
                class="q-pa-none"
            >
                <SystemAuditLog
                    :key="missionUuid"
                    :scope="{ kind: 'mission', uuid: missionUuid }"
                />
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
import CreateApiKeyDialogOpener from 'components/button-wrapper/create-api-key-dialog-opener.vue';
import DeleteMissionDialogOpener from 'components/button-wrapper/delete-mission-dialog-opener.vue';
import EditMissionDialogOpener from 'components/button-wrapper/edit-mission-dialog-opener.vue';
import MoveMissionDialogOpener from 'components/button-wrapper/move-mission-dialog-pener.vue';
import ButtonGroup from 'components/buttons/button-group.vue';
import KleinDownloadMission from 'components/cli-links/klein-download-mission.vue';
import ActionMenu from 'components/common/action-menu.vue';
import MenuItem from 'components/common/menu-item.vue';
import PageErrorState from 'components/common/page-error-state.vue';
import MissionActions from 'components/explorer-page/mission-actions.vue';
import MissionFiles from 'components/explorer-page/mission-files.vue';
import MissionHeaderFacts from 'components/explorer-page/mission-header-facts.vue';
import MissionInfo from 'components/explorer-page/mission-info.vue';
import MissionMetadataDrawer from 'components/explorer-page/mission-metadata-drawer.vue';
import MissionPreview from 'components/explorer-page/mission-preview.vue';
import MissionTitleChips from 'components/explorer-page/mission-title-chips.vue';
import SystemAuditLog from 'components/system/system-audit-log.vue';
import TitleSection from 'components/title-section.vue';
import { copyToClipboard, useQuasar } from 'quasar';
import { useFoxglovePreviewEnabled } from 'src/composables/use-foxglove-preview';
import { visibleMissionTab } from 'src/composables/use-mission-neighbors';
import { useMissionReadme } from 'src/composables/use-mission-readme';
import { usePublicReadOnlyView } from 'src/composables/use-public-read-only-view';
import {
    canModifyMission,
    useMission,
    usePermissionsQuery,
    useProjectQuery,
} from 'src/hooks/query-hooks';
import { useMissionUUID, useProjectUUID } from 'src/hooks/router-hooks';
import { getPageLoadError } from 'src/services/error-handling';
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

const $router = useRouter();
const $route = useRoute();
const $q = useQuasar();

const missionUuid = useMissionUUID();
const projectUuid = useProjectUUID();
const isReadOnlyPublicView = usePublicReadOnlyView(projectUuid);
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

/** On phones the metadata chip moves below the title, next to the facts */
const isPhone = computed(() => $q.screen.xs);

const openMetadataDrawer = () => {
    isMetadataDrawerOpen.value = true;
};

const { readme, isLookupPending: isReadmeLookupPending } =
    useMissionReadme(missionUuid);

const { data: permissions } = usePermissionsQuery();
const canEditReadme = computed(() =>
    canModifyMission(missionUuid.value, projectUuid.value, permissions.value),
);
/** The audit log takes WRITE rights, the same as editing the README. */
const canReadAuditLog = canEditReadme;
/** Without a README, the tab is where those who may can add one. */
const isInfoAvailable = computed(() => !!readme.value || canEditReadme.value);
/**
 * An open editor keeps Mission info on screen, even if the README is deleted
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
        let requested = $route.params.tab as string | undefined;
        // a shared link to the audit log opens the default tab for those
        // who may not read it
        if (requested === 'audit-log' && !canReadAuditLog.value) {
            if (permissions.value === undefined) return '';
            requested = undefined;
        }
        if (requested && requested !== 'info') return requested;
        if (isEditingReadme.value) return 'info';
        // Query parameters only come from the file list (filters, paging,
        // sorting). A link carrying them is a saved file view, so it opens
        // on Files; showing Mission info first would drop them on the way.
        if (!requested && Object.keys($route.query).length > 0) return 'files';
        if (isReadmeLookupPending.value) return '';
        const showInfo = requested ? isInfoAvailable.value : !!readme.value;
        return showInfo ? 'info' : 'files';
    },
    set: (value: string) => {
        // the query holds the file list's filters, page and sorting
        void $router.push({
            params: { ...$route.params, tab: value },
            query: {},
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
    fetchStatus,
    isRefetching,
    refetch,
} = useMission(missionUuid);

const loadError = computed(() =>
    getPageLoadError(mission.value, missionError.value, fetchStatus.value),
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
