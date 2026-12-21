<template>
    <div>
        <PageErrorState
            v-if="loadError"
            :error="loadError"
            resource="project"
            :back-to="{ name: 'ProjectsPage' }"
            back-label="All projects"
            :is-retrying="isRefetching"
            :retry="refetch"
        />
        <title-section v-else :title="project?.name">
            <template #titleAppend>
                <div class="row no-wrap items-center" style="gap: 8px">
                    <public-project-chip v-if="project?.isPublic" />
                    <my-access-chip :project-uuid="projectUuid" />
                </div>
            </template>

            <template
                v-if="project?.description.trim() || showPublicAccessHint"
                #subtitle
            >
                <p
                    v-if="project?.description.trim()"
                    class="text-body2 text-grey-8 q-ma-none"
                >
                    {{ project.description }}
                </p>
                <div
                    v-if="showPublicAccessHint"
                    class="row items-center text-caption text-grey-8"
                    :class="{ 'q-mt-sm': project?.description.trim() }"
                    style="gap: 6px"
                >
                    <q-icon
                        name="sym_o_public"
                        size="16px"
                        class="text-secondary"
                    />
                    Everyone with a Kleinkram account can view and download this
                    project.
                    <change-project-rights-dialog-opener
                        v-if="projectUuid"
                        :project-uuid="projectUuid"
                        project-access-uuid=""
                    >
                        <a
                            class="text-button-primary text-weight-medium cursor-pointer"
                        >
                            Manage access
                        </a>
                    </change-project-rights-dialog-opener>
                </div>
            </template>

            <template #buttons>
                <button-group>
                    <project-star-button
                        v-if="projectUuid && project"
                        :project-uuid="projectUuid"
                        :starred="project.isStarred"
                        class="button-border"
                        style="height: 100%; min-height: 40px; min-width: 40px"
                    />

                    <ConfigureMetadataTypesDialogOpener
                        v-if="projectUuid && !isReadOnlyPublicView"
                        :project-uuid="projectUuid"
                    >
                        <q-btn
                            class="button-border"
                            flat
                            style="height: 100%; min-height: 40px"
                            color="primary"
                            icon="sym_o_sell"
                            :label="
                                $q.screen.xs ? undefined : 'Metadata fields'
                            "
                            aria-label="Metadata fields"
                            :disable="!projectUuid"
                        >
                            <q-tooltip v-if="$q.screen.xs">
                                Metadata fields
                            </q-tooltip>
                        </q-btn>
                    </ConfigureMetadataTypesDialogOpener>

                    <q-btn
                        icon="sym_o_more_vert"
                        class="button-border"
                        flat
                        style="height: 100%; min-height: 40px; min-width: 40px"
                        color="primary"
                        aria-label="More actions"
                    >
                        <q-tooltip> More actions</q-tooltip>

                        <action-menu v-if="projectUuid !== undefined">
                            <menu-item
                                icon="sym_o_fingerprint"
                                label="Copy UUID"
                                @click="copyProjectUuidToClipboard"
                            />
                            <create-api-key-dialog-opener
                                v-if="project && !isReadOnlyPublicView"
                                :scope-to="{
                                    kind: 'project',
                                    uuid: project.uuid,
                                    name: project.name,
                                }"
                            >
                                <menu-item
                                    icon="sym_o_key"
                                    label="Create API key"
                                />
                            </create-api-key-dialog-opener>
                            <template v-if="!isReadOnlyPublicView">
                                <q-separator />
                                <change-project-rights-dialog-opener
                                    :project-uuid="projectUuid"
                                    project-access-uuid=""
                                >
                                    <menu-item
                                        icon="sym_o_lock"
                                        label="Manage access"
                                    />
                                </change-project-rights-dialog-opener>
                                <edit-project-dialog-opener
                                    :project-uuid="projectUuid"
                                >
                                    <menu-item icon="sym_o_edit" label="Edit" />
                                </edit-project-dialog-opener>
                                <q-separator />
                                <DeleteProjectDialogOpener
                                    :project-uuid="projectUuid"
                                    :has-missions="
                                        (project?.missionCount ?? 0) > 0
                                    "
                                >
                                    <menu-item
                                        icon="sym_o_delete"
                                        label="Delete"
                                        negative
                                    />
                                </DeleteProjectDialogOpener>
                            </template>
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
                        label="Project info"
                        :disable="!isInfoAvailable"
                        :style="isInfoAvailable ? 'color: #222' : undefined"
                    >
                        <q-tooltip v-if="!isInfoAvailable && !isReadmePending">
                            This project has no README
                        </q-tooltip>
                    </q-tab>
                    <q-tab
                        name="missions"
                        label="Missions"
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
        <div v-if="!loadError">
            <div
                v-if="isReadOnlyPublicView"
                class="row items-center no-wrap q-pa-md public-project-banner"
                :class="$q.screen.xs ? 'q-mt-md' : 'q-mt-lg'"
            >
                <q-icon
                    name="sym_o_public"
                    size="22px"
                    class="q-mr-md text-secondary"
                />
                <div>
                    <span class="text-weight-bold">
                        This is a public project.
                    </span>
                    You can browse and download all missions, but you cannot
                    upload or change anything.
                </div>
            </div>
            <div
                v-if="!activeTab || !project"
                class="row justify-center q-mt-xl text-grey-7"
            >
                <q-spinner-dots size="2em" />
            </div>

            <q-tab-panels
                v-else
                v-model="activeTab"
                style="background: transparent"
            >
                <q-tab-panel name="info" class="q-pa-none">
                    <!-- keyed: an edit must never end up in another project -->
                    <ProjectInfo
                        :key="projectUuid ?? ''"
                        :project-uuid="projectUuid"
                        :can-edit="canEditReadme"
                        class="q-mt-lg"
                        @editing="setEditingReadme"
                    />
                </q-tab-panel>

                <q-tab-panel name="missions" class="q-pa-none">
                    <ProjectMissions />
                </q-tab-panel>

                <q-tab-panel
                    v-if="canReadAuditLog && projectUuid"
                    name="audit-log"
                    class="q-pa-none q-mt-lg"
                >
                    <SystemAuditLog
                        :key="projectUuid"
                        :scope="{ kind: 'project', uuid: projectUuid }"
                    />
                </q-tab-panel>
            </q-tab-panels>
        </div>
    </div>
</template>

<script setup lang="ts">
import CreateApiKeyDialogOpener from 'components/button-wrapper/create-api-key-dialog-opener.vue';
import DeleteProjectDialogOpener from 'components/button-wrapper/delete-project-dialog-opener.vue';
import ChangeProjectRightsDialogOpener from 'components/button-wrapper/dialog-opener-change-project-rights.vue';
import ConfigureMetadataTypesDialogOpener from 'components/button-wrapper/dialog-opener-configure-metadata-types.vue';
import EditProjectDialogOpener from 'components/button-wrapper/edit-project-dialog-opener.vue';
import ButtonGroup from 'components/buttons/button-group.vue';
import ActionMenu from 'components/common/action-menu.vue';
import MenuItem from 'components/common/menu-item.vue';
import PageErrorState from 'components/common/page-error-state.vue';
import ProjectStarButton from 'components/common/project-star-button.vue';
import PublicProjectChip from 'components/common/public-project-chip.vue';
import ProjectInfo from 'components/explorer-page/project-info.vue';
import ProjectMissions from 'components/explorer-page/project-missions.vue';
import MyAccessChip from 'components/my-access/my-access-chip.vue';
import SystemAuditLog from 'components/system/system-audit-log.vue';
import TitleSection from 'components/title-section.vue';
import { copyToClipboard, useQuasar } from 'quasar';
import { useProjectReadme } from 'src/composables/use-project-readme';
import { usePublicReadOnlyView } from 'src/composables/use-public-read-only-view';
import {
    canDeleteProject,
    canModifyProject,
    usePermissionsQuery,
    useProjectQuery,
} from 'src/hooks/query-hooks';
import { useProjectUUID } from 'src/hooks/router-hooks';
import { getPageLoadError } from 'src/services/error-handling';
import { computed, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';

const $q = useQuasar();
const $route = useRoute();
const $router = useRouter();
const projectUuid = useProjectUUID();
const {
    data: project,
    error: projectError,
    fetchStatus,
    isRefetching,
    refetch,
} = useProjectQuery(projectUuid);

const loadError = computed(() =>
    getPageLoadError(project.value, projectError.value, fetchStatus.value),
);

const { data: permissions } = usePermissionsQuery();
const isReadOnlyPublicView = usePublicReadOnlyView(projectUuid);

const {
    readme,
    hasError: hasReadmeError,
    isPending: isReadmePending,
} = useProjectReadme(projectUuid);

const canEditReadme = computed(() =>
    canModifyProject(projectUuid.value, permissions.value),
);
/** The audit log takes WRITE rights, the same as editing the README. */
const canReadAuditLog = canEditReadme;
/**
 * Without a README, the tab is where those who may can add one. It also shows
 * that the README could not be loaded.
 */
const isInfoAvailable = computed(
    () => !!readme.value || hasReadmeError.value || canEditReadme.value,
);
/**
 * An open editor keeps Project info on screen, even if the README is deleted
 * meanwhile: a refresh must never take away unsaved text.
 */
const isEditingReadme = ref(false);
function setEditingReadme(value: boolean): void {
    isEditingReadme.value = value;
}

/**
 * Without a tab in the URL the project opens on its README, or on its
 * missions when it has none. Until the README is loaded there is no tab to
 * show, which renders a spinner instead of flashing the missions first.
 */
const activeTab = computed({
    get: (): string => {
        let requested = $route.params.projectTab as string | undefined;
        // a shared link to the audit log opens the default tab for those
        // who may not read it
        if (requested === 'audit-log' && !canReadAuditLog.value) {
            if (permissions.value === undefined) return '';
            requested = undefined;
        }
        if (requested && requested !== 'info') return requested;
        if (isEditingReadme.value) return 'info';
        // Query parameters only come from the mission list (search, paging,
        // sorting), so a link carrying them opens on Missions.
        if (!requested && Object.keys($route.query).length > 0) {
            return 'missions';
        }
        if (isReadmePending.value) return '';
        const showInfo = requested ? isInfoAvailable.value : !!readme.value;
        return showInfo ? 'info' : 'missions';
    },
    set: (value: string) => {
        // the query holds the mission list's search, page and sorting
        void $router.push({
            params: { ...$route.params, projectTab: value },
            query: {},
        });
    },
});

/** Tells the users who manage access that the project is public. */
const showPublicAccessHint = computed(
    () =>
        project.value?.isPublic === true &&
        canDeleteProject(projectUuid.value, permissions.value),
);

const copyProjectUuidToClipboard = async (): Promise<void> => {
    await copyToClipboard(projectUuid.value ?? '');
};
</script>

<style scoped>
.public-project-banner {
    background: #ffffff;
    border: 1px solid #cfe6d6;
    border-left: 4px solid #1b7a3a;
    border-radius: 3px;
}
</style>
