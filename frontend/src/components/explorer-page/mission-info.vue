<template>
    <ReadmePanel
        :readme="content"
        :is-loading="isContentLoading"
        :has-error="!!contentError"
        :error="contentError"
        :is-retrying="isContentRetrying"
        :retry="retryContent"
        :can-edit="canEdit"
        :save-readme="save"
        :load-latest="loadLatest"
        :images="{ files: images, pending }"
        @editing="forwardEditing"
        @add-images="uploadImages"
    >
        <template #name>
            <router-link
                v-if="readme"
                :to="{
                    name: ROUTES.FILE.routeName,
                    params: {
                        projectUuid,
                        missionUuid,
                        file_uuid: readme.uuid,
                    },
                }"
                class="text-grey-8"
            >
                {{ readme.filename }}
            </router-link>
        </template>
    </ReadmePanel>
</template>

<script setup lang="ts">
import type {
    FileDto,
    FileWithTopicDto,
} from '@kleinkram/api-dto/types/file/file.dto';
import { useQueryClient } from '@tanstack/vue-query';
import ReadmePanel from 'components/readme/readme-panel.vue';
import { useMissionImages } from 'src/composables/use-markdown-images';
import {
    fetchLatestReadme,
    useReadmeContent,
} from 'src/composables/use-mission-readme';
import { useMission } from 'src/hooks/query-hooks';
import { useMissionUUID, useProjectUUID } from 'src/hooks/router-hooks';
import ROUTES from 'src/router/routes';
import { createFileAction } from 'src/services/file-service';
import { updateMissionReadme } from 'src/services/mutations/mission';
import { Readme, ReadmeVersion } from 'src/types/readme';
import { computed, inject, reactive, Ref, ref, toRef, watch } from 'vue';

const properties = defineProps<{
    readme: FileDto | undefined;
    canEdit: boolean;
}>();

const emit = defineEmits<{
    editing: [editing: boolean];
}>();

function forwardEditing(value: boolean): void {
    emit('editing', value);
}

// Loaded here rather than on the page: the panel only mounts while Mission
// Info is the active tab, so other tabs never download the README.
const {
    content,
    isLoading: isContentLoading,
    error: contentError,
    isRetrying: isContentRetrying,
    retry: retryContent,
} = useReadmeContent(toRef(properties, 'readme'));

const projectUuid = useProjectUUID();
const missionUuid = useMissionUUID();
const queryClient = useQueryClient();

async function save(
    text: string,
    baseVersion: ReadmeVersion | undefined,
): Promise<void> {
    const saved = await updateMissionReadme(
        missionUuid.value ?? '',
        text,
        baseVersion === undefined ? null : String(baseVersion),
    );
    await Promise.all([
        // the README lookup lives under the file list of the mission
        queryClient.invalidateQueries({
            queryKey: ['files', missionUuid.value],
        }),
        queryClient.invalidateQueries({ queryKey: ['file', saved.fileUuid] }),
    ]);
}

const loadLatest = (): Promise<Readme | undefined> =>
    fetchLatestReadme(missionUuid.value ?? '');

const { data: mission } = useMission(missionUuid);
const uploads = inject<Ref<FileWithTopicDto[]>>('uploads', ref([]));

/**
 * Images added in the editor that are not ingested yet, by file name. One
 * that is still missing after a few minutes failed to upload or ingest, and
 * the README shows it as missing from then on.
 */
const PENDING_TIMEOUT_MS = 3 * 60 * 1000;
const pending = reactive(new Map<string, Blob>());
const images = useMissionImages(
    missionUuid,
    computed(() => pending.size > 0),
);
watch(images, (files) => {
    for (const name of pending.keys())
        if (files?.has(name)) pending.delete(name);
});

async function uploadImages(files: File[]): Promise<void> {
    if (!mission.value) return;
    for (const file of files) {
        pending.set(file.name, file);
        setTimeout(() => pending.delete(file.name), PENDING_TIMEOUT_MS);
    }
    await createFileAction(
        mission.value,
        mission.value.project,
        files,
        queryClient,
        ref({}),
        uploads,
    );
}
</script>
