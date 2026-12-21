<template>
    <base-dialog
        ref="dialogRef"
        v-model:error="errorMessage"
        :busy="running"
        size="sm"
        :submit-disabled="!confirmed || running"
        @submit="confirm"
    >
        <template #title>{{ title }}</template>
        <template #content>
            <ul v-if="missions.length > 1" class="mission-list q-mt-none">
                <li v-for="mission in missions" :key="mission.uuid">
                    {{ mission.name }}
                </li>
            </ul>
            <q-skeleton v-if="current === undefined" class="q-mb-sm" />
            <template v-else-if="fileCount > 0">
                <p class="q-mt-none q-mb-xs">
                    {{ filesSentence }}
                </p>
                <q-checkbox
                    v-model="filesConfirmed"
                    class="q-mb-sm"
                    :label="`Delete ${files} as well`"
                />
            </template>
            <label :for="inputId" class="confirm-label">
                Type <b>{{ phrase }}</b> to confirm. This can't be undone.
            </label>
            <q-input
                v-model="typed"
                no-error-icon
                :for="inputId"
                outlined
                dense
                autofocus
                autocomplete="off"
            />
        </template>

        <template #actions>
            <span class="disabled-reason">
                <dialog-action
                    :disable="!confirmed"
                    :loading="running"
                    :label="title"
                    danger
                    @click="confirm"
                />
                <q-tooltip v-if="!confirmed">{{
                    missingConfirmation
                }}</q-tooltip>
            </span>
        </template>
    </base-dialog>
</template>

<script setup lang="ts">
import type { FlatMissionDto } from '@kleinkram/api-dto/types/mission/mission.dto';
import { useQuery, useQueryClient } from '@tanstack/vue-query';
import DialogAction from 'components/common/dialog-action.vue';
import { useDialogPluginComponent } from 'quasar';
import { useDialogAction } from 'src/composables/use-dialog-action';
import BaseDialog from 'src/dialogs/base-dialog.vue';
import ROUTES from 'src/router/routes';
import { getDialogError, getErrorStatus } from 'src/services/error-handling';
import { formatSize } from 'src/services/general-formatting';
import { deleteMissions } from 'src/services/mutations/mission';
import { notify } from 'src/services/notify';
import { getMissions } from 'src/services/queries/mission';
import { computed, ref, useId, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

const { dialogRef, onDialogOK } = useDialogPluginComponent();
const { running, errorMessage, run } = useDialogAction(onDialogOK);

const { missions } = defineProps<{
    /** The missions to delete, with their files */
    missions: FlatMissionDto[];
}>();

const client = useQueryClient();
const route = useRoute();
const router = useRouter();

const inputId = `delete-mission-${useId()}`;
const typed = ref('');
const filesConfirmed = ref(false);

const single = computed(() =>
    missions.length === 1 ? missions[0] : undefined,
);
const title = computed(() =>
    single.value
        ? 'Delete mission'
        : `Delete ${String(missions.length)} missions`,
);
const phrase = computed(
    () => single.value?.name ?? `delete ${String(missions.length)} missions`,
);

// The table rows can be older than the files in the missions, and the
// confirmation has to name every file that is deleted.
const {
    data: fresh,
    error: loadError,
    refetch,
} = useQuery({
    queryKey: ['missions', 'to-delete', missions.map(({ uuid }) => uuid)],
    queryFn: () => getMissions(missions.map(({ uuid }) => uuid)),
    staleTime: 0,
    gcTime: 0,
});
const current = computed(() => fresh.value?.data);
watch(loadError, (error) => {
    if (error) errorMessage.value = getDialogError(error);
});

const fileCount = computed(() =>
    (current.value ?? []).reduce((sum, mission) => sum + mission.filesCount, 0),
);
const files = computed(() =>
    fileCount.value === 1 ? '1 file' : `${String(fileCount.value)} files`,
);
const filesSentence = computed(() => {
    const size = formatSize(
        (current.value ?? []).reduce((sum, mission) => sum + mission.size, 0),
    );
    return single.value
        ? `The mission contains ${files.value} (${size}).`
        : `The missions contain ${files.value} (${size}).`;
});

const confirmed = computed(
    () =>
        current.value !== undefined &&
        typed.value === phrase.value &&
        (fileCount.value === 0 || filesConfirmed.value),
);
const missingConfirmation = computed(() => {
    if (current.value === undefined) return 'Loading the files of the missions';
    return fileCount.value > 0 && !filesConfirmed.value
        ? `Confirm that the ${files.value} are deleted`
        : 'Type the confirmation to continue';
});

const confirm = async (): Promise<void> => {
    if (!confirmed.value) return;
    await run(async () => {
        try {
            await deleteMissions(
                missions.map((mission) => mission.uuid),
                fileCount.value,
            );
        } catch (error: unknown) {
            // Files may have arrived since the dialog opened. The new count
            // needs its own confirmation.
            if (getErrorStatus(error) === 409) {
                const confirmedCount = fileCount.value;
                await refetch();
                if (fileCount.value !== confirmedCount) {
                    filesConfirmed.value = false;
                }
            }
            throw error;
        }
        notify.success(
            single.value
                ? 'Mission deleted'
                : `${String(missions.length)} missions deleted`,
        );
        await leaveDeletedMission();
        await refresh();
    });
};

async function leaveDeletedMission(): Promise<void> {
    if (
        route.name === ROUTES.FILES.routeName &&
        missions.some(({ uuid }) => uuid === route.params.missionUuid)
    ) {
        await router.push({
            name: ROUTES.MISSIONS.routeName,
            params: {
                projectUuid: route.params.projectUuid,
                projectTab: 'missions',
            },
        });
    }
}

async function refresh(): Promise<void> {
    const deleted = new Set(missions.map(({ uuid }) => uuid));
    const projects = new Set(missions.map(({ project }) => project.uuid));
    await client.invalidateQueries({
        predicate: ({ queryKey: [kind, id] }) =>
            kind === 'missions' ||
            kind === 'projects' ||
            kind === 'files' ||
            (kind === 'mission' && deleted.has(String(id))) ||
            (kind === 'project' && projects.has(String(id))),
    });
}
</script>

<style scoped>
.confirm-label {
    display: block;
    margin-bottom: 4px;
    overflow-wrap: anywhere;
}

.mission-list {
    max-height: 160px;
    overflow-y: auto;
    padding-left: 20px;
    overflow-wrap: anywhere;
}
</style>
