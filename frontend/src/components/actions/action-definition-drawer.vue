<template>
    <q-drawer
        v-model="_open"
        side="right"
        :width="$q.screen.lt.md ? $q.screen.width : 800"
        style="bottom: 0 !important"
        bordered
        overlay
        persistent
        :behavior="$q.screen.lt.md ? 'mobile' : 'desktop'"
    >
        <DrawerHeader
            :title="
                mode === ActionDrawerMode.ACTION_RESTORE
                    ? 'Restore action template version'
                    : isEditing
                      ? 'Edit action template'
                      : 'Create action template'
            "
            @close="closeDrawer"
        />

        <q-separator />

        <div :class="$q.screen.xs ? 'q-pa-md' : 'q-pa-lg'">
            <span class="help-text">
                Define the technical specifications for an action. These
                settings serve as the blueprint for future executions.
            </span>

            <q-form
                ref="actionForm"
                class="flex column q-mt-md"
                @submit.prevent="saveTemplate"
            >
                <span class="text-h5">Template details</span>

                <div class="flex column q-gutter-y-md q-mt-sm">
                    <div v-if="!isEditing">
                        <label class="text-weight-bold">
                            Owner <span class="text-negative">*</span>
                        </label>
                        <template-owner-select
                            v-model="newOwner"
                            preselect-personal
                        />
                    </div>
                    <div v-if="!isEditing">
                        <label class="text-weight-bold">Visibility</label>
                        <q-option-group
                            v-model="newVisibility"
                            :options="visibilityOptions"
                            dense
                            class="q-mt-xs"
                        />
                    </div>
                    <div v-if="isEditing && sharing" class="sharing">
                        <div class="sharing__row">
                            <q-icon
                                :name="templateOwnerIcon(sharing)"
                                size="20px"
                                class="text-grey-8"
                            />
                            <div class="col">
                                <div class="text-weight-bold">Owner</div>
                                <div>{{ ownerLabel(sharing) }}</div>
                                <div class="text-caption text-grey-7">
                                    {{ maintainersOf(sharing.owner) }}
                                </div>
                            </div>
                            <q-btn
                                flat
                                no-caps
                                class="button-border text-black"
                                label="Change owner"
                                @click="openChangeOwner"
                            />
                        </div>
                        <q-separator />
                        <div class="sharing__row">
                            <q-icon
                                :name="
                                    sharing.visibility ===
                                    TemplateVisibility.EVERYONE
                                        ? 'sym_o_public'
                                        : 'sym_o_lock'
                                "
                                size="20px"
                                class="text-grey-8"
                            />
                            <div class="col">
                                <div class="text-weight-bold">Visibility</div>
                                <div>
                                    {{
                                        visibilityLabel(
                                            sharing.visibility,
                                            sharing.owner,
                                        )
                                    }}
                                </div>
                            </div>
                            <q-btn
                                flat
                                no-caps
                                class="button-border text-black"
                                label="Change visibility"
                                @click="openChangeVisibility"
                            />
                        </div>
                    </div>
                    <div>
                        <label class="text-weight-bold">
                            Action name <span class="text-negative">*</span>
                        </label>
                        <q-input
                            v-model="localTemplate.name"
                            outlined
                            dense
                            placeholder="e.g. lidar-validation"
                            :readonly="isEditing"
                            :hint="
                                isEditing
                                    ? 'Name cannot be changed when creating a new version'
                                    : ''
                            "
                            lazy-rules
                            :rules="[
                                (val) => !!val || 'Name is required',
                                (val) =>
                                    isEditing ||
                                    (getNameValidationError(
                                        val,
                                        'Action name',
                                    ) ??
                                        true),
                                () =>
                                    isNameAvailable ||
                                    'This name is already taken',
                            ]"
                            :error="
                                !isNameAvailable &&
                                !isCheckingName &&
                                !!localTemplate.name &&
                                !isEditing
                            "
                            error-message="This action name is already in use."
                            @update:model-value="onNameChange"
                        >
                            <template
                                v-if="!isEditing && localTemplate.name"
                                #append
                            >
                                <q-spinner
                                    v-if="isCheckingName"
                                    color="primary"
                                    size="1em"
                                >
                                    <q-tooltip
                                        anchor="top middle"
                                        self="bottom middle"
                                    >
                                        Validating action name availability...
                                    </q-tooltip>
                                </q-spinner>

                                <q-icon
                                    v-else-if="
                                        isNameAvailable && !nameCheckDirty
                                    "
                                    name="sym_o_check_circle"
                                    color="positive"
                                />
                            </template>
                        </q-input>
                    </div>

                    <div>
                        <label class="text-weight-bold">
                            Description <span class="text-negative">*</span>
                        </label>
                        <q-input
                            v-model="localTemplate.description"
                            outlined
                            dense
                            type="textarea"
                            rows="3"
                            placeholder="Describe what this action does..."
                            lazy-rules
                            :rules="[
                                (val) => !!val || 'Description is required',
                            ]"
                        />
                    </div>

                    <div>
                        <label class="text-weight-bold">
                            Docker image <span class="text-negative">*</span>
                        </label>
                        <q-input
                            v-model="localTemplate.imageName"
                            outlined
                            dense
                            placeholder="registry.example.com/namespace/image:tag"
                            lazy-rules
                            :rules="[
                                (val) => !!val || 'Docker image is required',
                                (val) =>
                                    isValidDockerImageName(val) ||
                                    'Invalid image name. Only alphanumeric, dots, hyphens, and underscores are allowed.',
                            ]"
                        />
                    </div>
                    <div>
                        <label class="text-weight-bold">Default command</label>
                        <q-input
                            v-model="localTemplate.command"
                            outlined
                            dense
                            placeholder="Command to execute"
                        />
                    </div>
                    <div>
                        <label class="text-weight-bold">Entrypoint</label>
                        <q-input
                            v-model="localTemplate.entrypoint"
                            outlined
                            dense
                            placeholder="Overwrite entrypoint"
                        />
                    </div>
                    <div>
                        <label class="text-weight-bold">
                            File access rights
                        </label>
                        <q-select
                            v-model="selectedAccessRights"
                            :options="accessOptions"
                            outlined
                            dense
                            map-options
                            emit-value
                        />
                    </div>
                </div>

                <span class="text-h5 q-mt-lg">Compute resources</span>
                <ComputeResourcesSelector
                    :cpu-cores="localTemplate.cpuCores ?? 1"
                    :cpu-memory="localTemplate.cpuMemory ?? 2"
                    :gpu-memory="localTemplate.gpuMemory ?? -1"
                    :max-runtime="localTemplate.maxRuntime ?? 2"
                    @update:cpu-cores="onUpdateCpuCores"
                    @update:cpu-memory="onUpdateCpuMemory"
                    @update:gpu-memory="onUpdateGpuMemory"
                    @update:max-runtime="onUpdateMaxRuntime"
                />

                <q-separator class="q-my-lg" />

                <div class="row justify-end q-gutter-x-sm">
                    <q-btn
                        flat
                        label="Cancel"
                        color="grey-7"
                        @click="closeDrawer"
                    />
                    <q-btn
                        unelevated
                        class="bg-button-secondary text-on-color"
                        :label="
                            mode === ActionDrawerMode.ACTION_RESTORE
                                ? 'Restore version'
                                : isEditing
                                  ? 'Save new version'
                                  : 'Create template'
                        "
                        type="submit"
                        :loading="isSaving"
                        :disable="!isNameAvailable && !isEditing"
                    />
                </div>
            </q-form>
        </div>
    </q-drawer>
</template>

<script setup lang="ts">
import type {
    ActionTemplateDto,
    TemplateOwnerDto,
} from '@kleinkram/api-dto/types/actions/action-template.dto';
import type { CreateTemplateDto } from '@kleinkram/api-dto/types/actions/create-template.dto';
import type { UpdateTemplateDto } from '@kleinkram/api-dto/types/actions/update-template.dto';
import {
    AccessGroupRights,
    TemplateOwnerKind,
    TemplateVisibility,
} from '@kleinkram/shared';
import {
    getNameValidationError,
    isImageInDockerNamespace,
    isValidDockerImageName,
} from '@kleinkram/validation/frontend';
import ComputeResourcesSelector from 'components/actions/compute-resources-selector.vue';
import TemplateOwnerSelect from 'components/actions/template-owner-select.vue';
import DrawerHeader from 'components/common/drawer-header.vue';
import { debounce, Dialog, QForm } from 'quasar';
import { ActionService } from 'src/api/services/action.service';
import {
    useCreateTemplate,
    useUpdateTemplateVersion,
} from 'src/composables/use-action-mutations';
import { useDockerHubNamespace } from 'src/composables/use-docker-hub-namespace';
import ChangeTemplateOwnerDialog from 'src/dialogs/change-template-owner-dialog.vue';
import ChangeTemplateVisibilityDialog from 'src/dialogs/change-template-visibility-dialog.vue';
import { ActionDrawerMode } from 'src/router/enums';
import { getErrorMessage } from 'src/services/error-handling';
import { accessGroupRightsMap } from 'src/services/generic';
import { notify } from 'src/services/notify';
import {
    maintainersOf,
    ownerLabel,
    ownerOnlyLabel,
    templateOwnerIcon,
    visibilityLabel,
} from 'src/services/template-owner';
import { computed, nextTick, ref, watch } from 'vue';

const props = defineProps<{
    open: boolean;
    mode?: ActionDrawerMode;
    initialTemplate?: ActionTemplateDto | undefined;
}>();

const emits = defineEmits(['close', 'saved']);

const _open = ref(false);
const isSaving = ref(false);
const dockerHubNamespace = useDockerHubNamespace();
const actionForm = ref<QForm | null>();

// Name Validation State
const isCheckingName = ref(false);
const isNameAvailable = ref(true);
const nameCheckDirty = ref(false);

const defaultTemplate: CreateTemplateDto = {
    name: '',
    description: '',
    command: '',
    dockerImage: '',
    cpuCores: 2,
    cpuMemory: 4,
    gpuMemory: -1,
    maxRuntime: 2,
    entrypoint: '',
    accessRights: AccessGroupRights.READ,
};

// eslint-disable-next-line @typescript-eslint/no-misused-spread
const localTemplate = ref<Partial<ActionTemplateDto>>({ ...defaultTemplate });

// Access Rights Options
const selectedAccessRights = computed({
    get: () => localTemplate.value.accessRights ?? AccessGroupRights.READ,
    set: (value) => {
        localTemplate.value.accessRights = value;
    },
});

const accessOptions = Object.keys(accessGroupRightsMap)
    .map((key) => {
        const right = Number.parseInt(key, 10) as AccessGroupRights;
        return {
            label: accessGroupRightsMap[right],
            value: right,
        };
    })
    .filter(({ value }) => value !== AccessGroupRights._ADMIN);

const isEditing = computed(() => !!props.initialTemplate?.uuid);

// owner and visibility of a new template
const newOwner = ref<TemplateOwnerDto | null>(null);
const newVisibility = ref(TemplateVisibility.OWNER);
const visibilityOptions = computed(() => [
    {
        label: ownerOnlyLabel(newOwner.value, true),
        value: TemplateVisibility.OWNER,
    },
    { label: 'Everyone', value: TemplateVisibility.EVERYONE },
]);

// owner and visibility of the edited template, changed by their own dialogs
const sharing = ref<ActionTemplateDto>();

function openChangeOwner(): void {
    const template = sharing.value;
    if (!template) return;
    Dialog.create({
        component: ChangeTemplateOwnerDialog,
        componentProps: { template },
    }).onOk((updated: ActionTemplateDto) => {
        sharing.value = updated;
    });
}

function openChangeVisibility(): void {
    const template = sharing.value;
    if (!template) return;
    Dialog.create({
        component: ChangeTemplateVisibilityDialog,
        componentProps: { template },
    }).onOk((updated: ActionTemplateDto) => {
        sharing.value = updated;
    });
}

// --- Composable Hooks ---
const { mutateAsync: createTemplate } = useCreateTemplate();
const { mutateAsync: updateTemplate } = useUpdateTemplateVersion();

// --- Name Validation Logic ---

// We still use ActionService directly for this debounce check as it's not a reactive query
const checkName = debounce(async (name: string) => {
    if (!name || isEditing.value) {
        isCheckingName.value = false;
        nameCheckDirty.value = false;
        return;
    }

    try {
        isNameAvailable.value = await ActionService.checkNameAvailability(name);
    } catch (error) {
        console.error('Failed to check name availability', error);
        isNameAvailable.value = true;
    } finally {
        isCheckingName.value = false;
        nameCheckDirty.value = false;
    }
}, 500);

function onNameChange(value: string | number | null): void {
    if (isEditing.value) return;

    // Reset state immediately on type
    isNameAvailable.value = true;
    nameCheckDirty.value = true;

    if (value === null) {
        isCheckingName.value = false;
        nameCheckDirty.value = false;
        return;
    }
    if (value.toString().length > 0) {
        isCheckingName.value = true;
        checkName(value.toString());
    } else {
        isCheckingName.value = false;
        nameCheckDirty.value = false;
    }
}

// --- Watchers ---

watch(
    () => props.open,
    (value) => {
        _open.value = value;
        if (value) {
            isNameAvailable.value = true;
            isCheckingName.value = false;
            nameCheckDirty.value = false;

            newOwner.value = null;
            newVisibility.value = TemplateVisibility.OWNER;
            sharing.value = props.initialTemplate;

            if (props.initialTemplate) {
                // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
                localTemplate.value = {
                    // eslint-disable-next-line unicorn/prefer-structured-clone
                    ...JSON.parse(JSON.stringify(props.initialTemplate)),
                    imageName: props.initialTemplate.imageName,
                };
            } else {
                // eslint-disable-next-line @typescript-eslint/no-misused-spread
                localTemplate.value = { ...defaultTemplate };
            }

            void nextTick(() => {
                actionForm.value?.resetValidation();
            });
        }
    },
);

watch(
    () => _open.value,
    (value) => {
        if (!value) emits('close');
    },
);

// --- Saving Logic ---

function ownerFields(owner: TemplateOwnerDto | null): {
    ownerGroupUuid?: string;
    ownerProjectUuid?: string;
} {
    if (owner?.kind === TemplateOwnerKind.PROJECT) {
        return { ownerProjectUuid: owner.uuid };
    }
    if (owner?.kind === TemplateOwnerKind.GROUP) {
        return { ownerGroupUuid: owner.uuid };
    }
    return {};
}

async function saveTemplate(): Promise<void> {
    // Client side guard
    if (!isEditing.value && !isNameAvailable.value) {
        return;
    }

    isSaving.value = true;
    try {
        const basePayload = {
            name: localTemplate.value.name ?? '',
            description: localTemplate.value.description ?? '',
            command: localTemplate.value.command ?? '',
            dockerImage: localTemplate.value.imageName ?? '',
            cpuCores: localTemplate.value.cpuCores ?? 1,
            cpuMemory: localTemplate.value.cpuMemory ?? 2,
            maxRuntime: localTemplate.value.maxRuntime ?? 2,
            entrypoint: localTemplate.value.entrypoint ?? '',
            accessRights:
                localTemplate.value.accessRights ?? AccessGroupRights.READ,
            gpuMemory: localTemplate.value.gpuMemory ?? -1,
        };

        // 2. Validate Namespace
        if (
            !isImageInDockerNamespace(
                basePayload.dockerImage,
                dockerHubNamespace.value,
            )
        ) {
            throw new Error(
                `Image name must start with "${dockerHubNamespace.value}/"`,
            );
        }

        // 3. Send to Backend via Composable
        if (isEditing.value && props.initialTemplate?.uuid) {
            const updatePayload: UpdateTemplateDto = {
                ...basePayload,
                uuid: props.initialTemplate.uuid,
            };
            await updateTemplate(updatePayload);
            notify.success(
                props.mode === ActionDrawerMode.ACTION_RESTORE
                    ? 'Version restored as a new version'
                    : 'New version created',
            );
        } else {
            await createTemplate({
                ...basePayload,
                visibility: newVisibility.value,
                ...ownerFields(newOwner.value),
            });
            notify.success('Action template created');
        }

        emits('saved');
        closeDrawer();
    } catch (error: unknown) {
        notify.error(getErrorMessage(error, 'Error saving template'));
    } finally {
        isSaving.value = false;
    }
}

function closeDrawer(): void {
    _open.value = false;
}

function onUpdateCpuCores(value: number): void {
    localTemplate.value.cpuCores = value;
}

function onUpdateCpuMemory(value: number): void {
    localTemplate.value.cpuMemory = value;
}

function onUpdateGpuMemory(value: number): void {
    localTemplate.value.gpuMemory = value;
}

function onUpdateMaxRuntime(value: number): void {
    localTemplate.value.maxRuntime = value;
}
</script>

<style scoped>
.sharing {
    border: 1px solid #e0e0e0;
    border-radius: 4px;
}

.sharing__row {
    display: flex;
    gap: 12px;
    align-items: center;
    padding: 10px 12px;
}
</style>
