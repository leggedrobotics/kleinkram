<template>
    <BaseDialog
        ref="dialogRef"
        v-model:error="errorMessage"
        :busy="creating"
        fixed-height
        size="lg"
        :dirty="dirty"
        :submit-disabled="creating"
        @submit="onSubmit"
    >
        <template #title>Create project</template>

        <template #tabs>
            <dialog-tabs v-model="tab">
                <q-tab name="details" label="Details" />
                <q-tab
                    name="metadata"
                    label="Metadata"
                    :disable="!formIsValid"
                />
                <q-tab
                    name="settings"
                    label="Settings"
                    :disable="!formIsValid"
                />
                <q-tab
                    name="manage_access"
                    label="Access"
                    :disable="!formIsValid"
                />
            </dialog-tabs>
        </template>

        <template #content>
            <div class="dialog-tab-panels">
                <div
                    role="tabpanel"
                    class="dialog-tab-panel"
                    :class="{ 'dialog-tab-panel--active': tab === 'details' }"
                    :inert="tab !== 'details'"
                >
                    <q-form ref="formReference" greedy @submit.prevent>
                        <label :for="nameId">
                            Name<span class="text-error">*</span>
                        </label>
                        <NameField
                            :id="nameId"
                            v-model="newProjectName"
                            label="Project name"
                            autofocus
                            :server-error="serverNameError"
                            @edit="onNameUpdate"
                        />

                        <label :for="descriptionId">
                            Description<span class="text-error">*</span>
                        </label>
                        <q-input
                            v-model="newProjectDescription"
                            :for="descriptionId"
                            name="projectDescription"
                            type="textarea"
                            outlined
                            dense
                            no-error-icon
                            lazy-rules
                            color="button-primary"
                            :rules="[required('Project description')]"
                        />
                    </q-form>
                </div>

                <div
                    role="tabpanel"
                    class="dialog-tab-panel"
                    :class="{ 'dialog-tab-panel--active': tab === 'metadata' }"
                    :inert="tab !== 'metadata'"
                >
                    <ConfigureMetadata v-model:fields="metadataFields" />
                </div>

                <div
                    role="tabpanel"
                    class="dialog-tab-panel"
                    :class="{ 'dialog-tab-panel--active': tab === 'settings' }"
                    :inert="tab !== 'settings'"
                >
                    <setting-toggle
                        v-model="foxglovePreviewEnabled"
                        name="foxglovePreviewEnabled"
                        label="Show the Preview tab in missions"
                    >
                        <template
                            v-if="
                                systemSettings?.foxglovePreviewEnabled === false
                            "
                        >
                            Turned off for the whole instance by an admin.
                        </template>
                    </setting-toggle>
                    <setting-toggle
                        v-model="autoRecoverMcap"
                        name="autoRecoverMcap"
                        label="Recover corrupted MCAP files"
                    >
                        Runs mcap recover on MCAP files that fail to read and
                        uploads the result as a new version.
                    </setting-toggle>
                </div>

                <div
                    role="tabpanel"
                    class="dialog-tab-panel"
                    :class="{
                        'dialog-tab-panel--active': tab === 'manage_access',
                    }"
                    :inert="tab !== 'manage_access'"
                >
                    <access-rights-manager
                        v-model="accessGroups"
                        allow-expiration
                    />
                </div>
            </div>
        </template>
        <template #actions>
            <dialog-action
                v-if="tab === 'manage_access'"
                label="Create project"
                :loading="creating"
                @click="submitNewProject"
            />
            <dialog-action v-else label="Next" @click="nextTab" />
        </template>
    </BaseDialog>
</template>

<script setup lang="ts">
import BaseDialog from 'src/dialogs/base-dialog.vue';

import { getNameValidationError } from '@kleinkram/validation/frontend';
import { useQueryClient } from '@tanstack/vue-query';
import DialogAction from 'components/common/dialog-action.vue';
import DialogTabs from 'components/common/dialog-tabs.vue';
import NameField from 'components/common/name-field.vue';
import SettingToggle from 'components/common/setting-toggle.vue';
import type { AccessRightRow } from 'components/configure-access-rights/access-right-row';
import AccessRightsManager from 'components/configure-access-rights/access-rights-manager.vue';
import ConfigureMetadata from 'components/configure-metadata.vue';
import { QForm, useDialogPluginComponent } from 'quasar';
import { useSystemSettings } from 'src/composables/use-foxglove-preview';
import { useProjectDefaultAccess } from 'src/hooks/query-hooks';
import {
    type DialogError,
    focusField,
    getDialogError,
    getErrorMessage,
    isNameError,
} from 'src/services/error-handling';
import { required } from 'src/services/form-rules';
import type { MetadataFieldDraft } from 'src/services/mutations/metadata';
import { createProject } from 'src/services/mutations/project';
import { notify } from 'src/services/notify';
import { computed, nextTick, Ref, ref, useId, watch } from 'vue';

const { dialogRef, onDialogOK } = useDialogPluginComponent();
const queryClient = useQueryClient();

const nameId = `new-project-name-${useId()}`;
const descriptionId = `new-project-description-${useId()}`;

const newProjectName = ref('');
const newProjectDescription = ref('');
const foxglovePreviewEnabled = ref(true);
const autoRecoverMcap = ref(true);
const { data: systemSettings } = useSystemSettings();
const formReference = ref<QForm>();
// error returned by the server for a rejected name
const serverNameError = ref('');
const errorMessage = ref<DialogError>('');
const creating = ref(false);

const tab = ref('details');

const metadataFields: Ref<MetadataFieldDraft[]> = ref([]);

const { data: defaultRights } = useProjectDefaultAccess();

const accessGroups = ref<AccessRightRow[]>(defaultRights.value?.data ?? []);
watch(defaultRights, () => {
    accessGroups.value = defaultRights.value?.data ?? [];
});

// whether the other tabs can be opened; the fields show their own errors
const formIsValid = computed(
    () =>
        !serverNameError.value &&
        getNameValidationError(newProjectName.value) === undefined &&
        !!newProjectDescription.value.trim(),
);

const dirty = computed(
    () =>
        newProjectName.value !== '' ||
        newProjectDescription.value !== '' ||
        metadataFields.value.length > 0 ||
        !foxglovePreviewEnabled.value ||
        !autoRecoverMcap.value ||
        JSON.stringify(accessGroups.value) !==
            JSON.stringify(defaultRights.value?.data ?? []),
);

const onNameUpdate = (): void => {
    serverNameError.value = '';
};

/** Validates the details; shows them with the first invalid field focused */
async function validateDetails(): Promise<boolean> {
    if (formIsValid.value) return true;
    tab.value = 'details';
    await nextTick();
    await formReference.value?.validate(true);
    return false;
}

const nextTab = async (): Promise<void> => {
    if (!(await validateDetails())) return;
    switch (tab.value) {
        case 'details': {
            tab.value = 'metadata';

            break;
        }
        case 'metadata': {
            tab.value = 'settings';

            break;
        }
        case 'settings': {
            tab.value = 'manage_access';

            break;
        }
        // No default
    }
};

/** Enter moves to the next tab, and creates the project on the last one */
const onSubmit = (): void => {
    if (tab.value === 'manage_access') {
        void submitNewProject();
    } else {
        void nextTab();
    }
};

const submitNewProject = async (): Promise<void> => {
    if (creating.value || !(await validateDetails())) return;
    creating.value = true;
    errorMessage.value = '';
    try {
        await createProject(
            newProjectName.value,
            newProjectDescription.value,
            metadataFields.value,
            accessGroups.value.map((r) => ({
                accessGroupUUID: r.uuid,
                rights: r.rights,
                expirationDate: r.expirationDate
                    ? new Date(r.expirationDate).toISOString()
                    : null,
            })),
            // @ts-ignore
            defaultRights.value?.data
                .filter(
                    (r) => !accessGroups.value.some((a) => a.uuid === r.uuid),
                )
                .map((r) => r.uuid),
            autoRecoverMcap.value,
            foxglovePreviewEnabled.value,
        );
    } catch (error: unknown) {
        if (isNameError(error)) {
            // a rejected (e.g. taken) name is shown on the name field
            serverNameError.value = getErrorMessage(error);
            tab.value = 'details';
            focusField(nameId);
        } else {
            errorMessage.value = getDialogError(error);
        }
        return;
    } finally {
        creating.value = false;
    }

    notify.success('Project created');
    onDialogOK();

    await queryClient.invalidateQueries({ queryKey: ['projects'] });
    await queryClient.invalidateQueries({ queryKey: ['permissions'] });
};
</script>
