<template>
    <!-- Persistent, so the drawer stays open when picking a project writes
         it to the URL. -->
    <q-drawer
        v-model="_open"
        side="right"
        :width="$q.screen.lt.md ? $q.screen.width : 1000"
        style="bottom: 0 !important"
        bordered
        overlay
        persistent
        :behavior="$q.screen.lt.md ? 'mobile' : 'desktop'"
    >
        <DrawerHeader
            title="Run action"
            :subtitle="subtitle"
            @close="closeDrawer"
        />

        <q-separator />

        <div :class="$q.screen.xs ? 'q-pa-md' : 'q-pa-lg'">
            <InfoBanner
                v-if="canCreateTemplate && !isPickingTemplate"
                text="Need a different action configuration?"
                button-label="Create new action"
                @click="createAction"
            />

            <q-form @submit.prevent="submitAnalysis">
                <template v-if="isPickingTemplate">
                    <AppSelect
                        v-model="pickedTemplateUuid"
                        label="Action"
                        placeholder="Search actions"
                        required
                        searchable
                        :options="runnableTemplates"
                        option-label="name"
                        option-value="uuid"
                        :loading="isTemplatesLoading"
                        :rules="[(val) => !!val || 'Action is required']"
                    >
                        <template #option="{ itemProps, opt }">
                            <q-item v-bind="itemProps">
                                <q-item-section>
                                    <q-item-label>{{ opt.name }}</q-item-label>
                                    <q-item-label caption>
                                        {{ templateSummary(opt) }}
                                    </q-item-label>
                                </q-item-section>
                            </q-item>
                        </template>
                        <template #no-option>
                            <q-item>
                                <q-item-section class="text-grey-7">
                                    No matching actions
                                </q-item-section>
                            </q-item>
                        </template>
                    </AppSelect>
                    <q-separator class="q-my-lg" />
                </template>

                <span class="text-h5">Execution scope</span>
                <div class="q-mt-sm">
                    <template v-if="isBatch">
                        <label>Missions</label>
                        <div class="row q-gutter-xs q-mt-xs">
                            <q-chip
                                v-for="m in batchMissions"
                                :key="m.uuid"
                                :removable="batchMissionUuids.length > 1"
                                icon="sym_o_flag"
                                @remove="() => removeMission(m.uuid)"
                            >
                                {{ m.name }}
                            </q-chip>
                        </div>
                    </template>
                    <ScopeSelector
                        v-else
                        layout="column"
                        required
                        :current-mission-uuid="selectedMission?.uuid"
                        :custom-mission-rules="[
                            (val) => !!val || 'Mission is required',
                        ]"
                        @mission-selected="setMission"
                    />
                </div>

                <q-separator class="q-my-lg" />

                <template v-if="template">
                    <span class="text-h5">Action configuration</span>
                    <p class="text-grey-7 q-mb-md">
                        Review the configuration for this run.
                    </p>

                    <div class="flex column q-gutter-y-md">
                        <AppInput
                            :model-value="template?.imageName ?? null"
                            label="Docker image"
                            readonly
                        >
                            <template #prepend>
                                <q-icon name="sym_o_layers" />
                            </template>
                            <template #default>
                                <q-tooltip>
                                    To change this field, a new action version
                                    must be created.
                                </q-tooltip>
                            </template>
                        </AppInput>

                        <AppInput
                            :model-value="permissionLevel"
                            label="Permission level"
                            readonly
                        >
                            <template #prepend>
                                <q-icon name="sym_o_lock" />
                            </template>
                        </AppInput>

                        <AppInput
                            v-model="runtimeCommand"
                            label="Command"
                            placeholder="Use default"
                            hint="Leave empty to use the template default"
                        />
                    </div>

                    <div class="q-mt-md">
                        <ComputeResourcesFieldset
                            :model-value="computeStats"
                            readonly
                        />
                    </div>

                    <q-separator class="q-my-lg" />
                </template>

                <div
                    v-if="
                        canSubmit && isPermissionChecked && !hasLaunchPermission
                    "
                    class="row no-wrap items-center q-pa-sm q-mb-md rounded-borders bg-orange-1 text-orange-10"
                    role="status"
                >
                    <q-icon name="sym_o_lock" size="sm" class="q-mr-sm" />
                    <span>
                        This action needs {{ permissionLevel }} access, which
                        you don't have on all selected missions. Pick other
                        missions or ask a project admin for access.
                    </span>
                </div>

                <div class="row justify-end q-gutter-x-sm">
                    <q-btn
                        flat
                        label="Cancel"
                        color="grey-7"
                        @click="closeDrawer"
                    />
                    <div>
                        <q-btn
                            unelevated
                            class="bg-button-secondary text-on-color"
                            :label="submitLabel"
                            icon="sym_o_play_arrow"
                            type="submit"
                            :loading="isSubmitting"
                            :disable="!canSubmit || !hasLaunchPermission"
                        />
                        <q-tooltip v-if="!canSubmit">
                            {{
                                template
                                    ? 'Select a mission to run this action'
                                    : 'Select an action to run'
                            }}
                        </q-tooltip>
                    </div>
                </div>
            </q-form>
        </div>
    </q-drawer>
</template>

<script setup lang="ts">
import { Dialog } from 'quasar';
import ConfirmActionLaunchDialog from 'src/dialogs/confirm-action-launch-dialog.vue';
import ROUTES from 'src/router/routes';
import { notify } from 'src/services/notify';
import { computed, ref, watch } from 'vue';
import { useRouter } from 'vue-router';

// --- Shared Components ---
import ComputeResourcesFieldset from 'components/actions/compute-resources-fieldset.vue';
import AppInput from 'components/common/app-input.vue';
import AppSelect from 'components/common/app-select.vue';
import DrawerHeader from 'components/common/drawer-header.vue';
import ScopeSelector from 'components/common/scope-selector.vue';
import InfoBanner from 'components/info-banner.vue';

// --- Hooks & Services ---
import { useQueryClient } from '@tanstack/vue-query';
import { actionKeys } from 'src/api/keys/action-keys';
import { useSubmitAction } from 'src/composables/use-action-mutations';
import { useTemplateList } from 'src/composables/use-actions-queries';
import { useScopeSelection } from 'src/composables/use-scope-selection';
import {
    canCreateActionTemplate,
    canLaunchActionOnMissions,
    resolveLaunchTargets,
    useManyMissions,
    usePermissionsQuery,
} from 'src/hooks/query-hooks';

// --- Types ---
import type { ActionTemplateDto } from '@kleinkram/api-dto/types/actions/action-template.dto';
import { AccessGroupRights } from '@kleinkram/shared';

const props = defineProps<{
    open: boolean;
    /** Without a template, the drawer asks for one first */
    template?: ActionTemplateDto | undefined;
    /** Runs the action once on each of these missions instead of one picked in the drawer */
    missionUuids?: string[];
}>();

const emits = defineEmits(['close', 'create-action']);

// --- State ---
const queryClient = useQueryClient();
const router = useRouter();

const _open = ref(false);
const runtimeCommand = ref('');
const batchMissionUuids = ref<string[]>([]);
const pickedTemplateUuid = ref<string | null>(null);

const { mutateAsync: launchAction, isPending: isSubmitting } =
    useSubmitAction();

// --- Logic Reuse (Composable) ---
const { selectedProject, selectedMission, setMission } = useScopeSelection();

// --- Template ---
const isPickingTemplate = computed(() => !props.template);

const { data: templateList, isLoading: isTemplatesLoading } = useTemplateList(
    computed(() => ({ includeArchived: false })),
    computed(() => _open.value && isPickingTemplate.value),
);

const runnableTemplates = computed(() => templateList.value?.data ?? []);

const template = computed<ActionTemplateDto | undefined>(
    () =>
        props.template ??
        runnableTemplates.value.find(
            (t) => t.uuid === pickedTemplateUuid.value,
        ),
);

function templateSummary(t: ActionTemplateDto): string {
    const parts = [
        `v${t.version}`,
        `${String(t.cpuCores)} ${t.cpuCores === 1 ? 'core' : 'cores'}`,
    ];
    if (t.gpuMemory > -1) parts.push('GPU');
    parts.push(`${AccessGroupRights[t.accessRights].toLowerCase()} access`);
    return parts.join(' · ');
}

// --- Missions ---
const isBatch = computed(() => (props.missionUuids?.length ?? 0) > 0);

const { data: batchMissionsData } = useManyMissions(
    computed(() => ['missions', batchMissionUuids.value]),
    batchMissionUuids,
    computed(() => _open.value && batchMissionUuids.value.length > 0),
);

const batchMissions = computed(() =>
    (batchMissionsData.value?.data ?? []).filter((m) =>
        batchMissionUuids.value.includes(m.uuid),
    ),
);

const runCount = computed(() =>
    isBatch.value ? batchMissionUuids.value.length : 1,
);

const subtitle = computed(() =>
    template.value ? `${template.value.name} (v${template.value.version})` : '',
);

const submitLabel = computed(() =>
    isBatch.value && runCount.value > 1
        ? `Run on ${String(runCount.value)} missions`
        : 'Run action',
);

const computeStats = computed(() => ({
    cpuCores: template.value?.cpuCores ?? 0,
    cpuMemory: template.value?.cpuMemory ?? 0,
    maxRuntime: template.value?.maxRuntime ?? 0,
    gpuMemory: template.value?.gpuMemory ?? -1,
}));

const permissionLevel = computed(() => {
    if (!template.value) return '';
    return AccessGroupRights[template.value.accessRights];
});

// --- Permissions ---
const { data: permissions } = usePermissionsQuery();

const canCreateTemplate = computed(() =>
    canCreateActionTemplate(permissions.value),
);

// undefined while the selected missions are still loading.
const targetMissions = computed(() => {
    if (isBatch.value) {
        return resolveLaunchTargets(
            batchMissionUuids.value,
            batchMissionsData.value?.data,
        );
    }
    if (!selectedMission.value) return [];
    return [
        {
            missionUuid: selectedMission.value.uuid,
            projectUuid: selectedProject.value?.uuid,
        },
    ];
});

const isPermissionChecked = computed(
    () => targetMissions.value !== undefined && !!permissions.value,
);

const hasLaunchPermission = computed(
    () =>
        !!template.value &&
        targetMissions.value !== undefined &&
        canLaunchActionOnMissions(
            targetMissions.value,
            template.value.accessRights,
            permissions.value,
        ),
);

// --- Watchers ---
watch(
    () => props.open,
    (value) => {
        _open.value = value;
        if (!value) return;
        runtimeCommand.value = props.template?.command ?? '';
        pickedTemplateUuid.value = null;
        batchMissionUuids.value = [...(props.missionUuids ?? [])];
    },
);

watch(template, (value) => {
    if (!props.template) runtimeCommand.value = value?.command ?? '';
});

watch(
    () => _open.value,
    (value) => {
        if (!value && props.open) emits('close');
    },
);

// --- Handlers ---
function removeMission(uuid: string): void {
    batchMissionUuids.value = batchMissionUuids.value.filter(
        (id) => id !== uuid,
    );
}

function closeDrawer(): void {
    _open.value = false;
}

const canSubmit = computed(() => {
    return (
        !!template.value &&
        (isBatch.value
            ? batchMissionUuids.value.length > 0
            : !!selectedProject.value && !!selectedMission.value)
    );
});

const accessOf = (rights: AccessGroupRights): 'read' | 'write' | 'delete' => {
    if (rights === AccessGroupRights.DELETE) return 'delete';
    if (rights === AccessGroupRights.WRITE) return 'write';
    return 'read';
};

async function submitAnalysis(): Promise<void> {
    const chosen = template.value;
    if (!chosen || !hasLaunchPermission.value) return;

    const access = accessOf(chosen.accessRights);

    // Several runs, or runs that can change files, start only after the
    // reader has seen how many and with which rights.
    if (runCount.value > 1 || access !== 'read') {
        let launched: LaunchResult | undefined;
        Dialog.create({
            component: ConfirmActionLaunchDialog,
            componentProps: {
                access,
                runCount: runCount.value,
                templateName: chosen.name,
                // the dialog launches and shows a failure itself
                action: async () => {
                    launched = await launch();
                },
            },
        }).onOk(() => {
            if (launched !== undefined) void afterLaunch(launched);
        });
    } else {
        try {
            await afterLaunch(await launch());
        } catch (error: unknown) {
            const message =
                error instanceof Error
                    ? error.message
                    : 'Unknown error occurred';
            notify.error(message || 'Run failed', { error });
        }
    }
}

type LaunchResult = Awaited<ReturnType<typeof launchAction>>;

/** Launches the action; throws if the server rejects it */
async function launch(): Promise<LaunchResult> {
    if (!template.value) throw new Error('No action template selected');
    return launchAction({
        templateUUID: template.value.uuid,
        missionUUID:
            !isBatch.value && selectedMission.value
                ? selectedMission.value.uuid
                : undefined,
        missionUUIDs: isBatch.value ? batchMissionUuids.value : undefined,
    });
}

/** After a successful launch: confirm it and open the run(s) */
async function afterLaunch(result: LaunchResult): Promise<void> {
    notify.success(
        Array.isArray(result) && result.length > 1
            ? `Started ${String(result.length)} runs`
            : 'Action started',
    );

    await queryClient.invalidateQueries({
        queryKey: actionKeys.templates.all,
    });
    await queryClient.invalidateQueries({
        queryKey: actionKeys.all,
    });

    await (Array.isArray(result)
        ? router.push({
              name: ROUTES.ACTION.routeName,
              params: { tab: 'runs' },
          })
        : router.push({
              name: ROUTES.ANALYSIS_DETAILS.routeName,
              params: { id: result.actionUUID },
          }));
}

const createAction = (): void => {
    emits('create-action');
};
</script>
