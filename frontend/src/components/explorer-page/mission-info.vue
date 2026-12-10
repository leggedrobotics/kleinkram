<template>
    <div v-if="isPdf && readme && !editing">
        <div
            class="row no-wrap items-center q-mb-sm text-grey-8 mission-info__bar"
        >
            <q-icon name="sym_o_picture_as_pdf" size="18px" class="q-mr-xs" />
            <ReadmeFilePicker
                :mission-uuid="missionUuid ?? ''"
                :readme="readme"
                :can-edit="canEdit"
            />
            <q-space />
            <span class="text-grey-7 text-right">
                Updated
                {{
                    formatDate(
                        readme.activeVersion?.createdAt ?? readme.createdAt,
                    )
                }}
            </span>
        </div>
        <ReadmeErrorState
            v-if="pdfUrlError"
            :error="pdfUrlError"
            :retry="retryPdfUrl"
            :is-retrying="isPdfUrlFetching"
        />
        <PdfViewer v-else :url="pdfUrl" />
    </div>
    <ReadmePanel
        v-else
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
            <ReadmeFilePicker
                :mission-uuid="missionUuid ?? ''"
                :readme="readme"
                :can-edit="canEdit"
            />
        </template>
    </ReadmePanel>
</template>

<script setup lang="ts">
import type {
    FileDto,
    FileWithTopicDto,
} from '@kleinkram/api-dto/types/file/file.dto';
import { FileType } from '@kleinkram/shared';
import { useQuery, useQueryClient } from '@tanstack/vue-query';
import PdfViewer from 'components/inspect-file/viewers/pdf-viewer.vue';
import ReadmeErrorState from 'components/readme/readme-error-state.vue';
import ReadmeFilePicker from 'components/readme/readme-file-picker.vue';
import ReadmePanel from 'components/readme/readme-panel.vue';
import { useMissionImages } from 'src/composables/use-markdown-images';
import {
    fetchLatestReadme,
    isReadmePdf,
    useReadmeContent,
} from 'src/composables/use-mission-readme';
import { useMission } from 'src/hooks/query-hooks';
import { useMissionUUID } from 'src/hooks/router-hooks';
import { formatDate } from 'src/services/date-formating';
import { getErrorStatus } from 'src/services/error-handling';
import { createFileAction } from 'src/services/file-service';
import { updateMissionReadme } from 'src/services/mutations/mission';
import { downloadFile } from 'src/services/queries/file';
import { Readme, ReadmeVersion } from 'src/types/readme';
import { computed, inject, reactive, Ref, ref, watch } from 'vue';

const properties = defineProps<{
    readme: FileDto | undefined;
    canEdit: boolean;
}>();

const emit = defineEmits<{
    editing: [editing: boolean];
}>();

/**
 * Whether the Markdown editor is open. It stays on screen when another
 * editor marks a PDF meanwhile, so that the draft is not thrown away.
 */
const editing = ref(false);

function forwardEditing(value: boolean): void {
    editing.value = value;
    emit('editing', value);
}

const isPdf = computed(() => properties.readme?.type === FileType.PDF);

// Loaded here rather than on the page: the panel only mounts while Mission
// Info is the active tab, so other tabs never download the README.
const {
    content,
    isLoading: isContentLoading,
    error: contentError,
    isRetrying: isContentRetrying,
    retry: retryContent,
} = useReadmeContent(
    computed(() => (isPdf.value ? undefined : properties.readme)),
);

// The listed version, like the text of a Markdown README.
const {
    data: pdfUrl,
    error: pdfUrlError,
    isFetching: isPdfUrlFetching,
    refetch: refetchPdfUrl,
} = useQuery({
    queryKey: computed(() => [
        'files',
        'readmePdf',
        properties.readme?.uuid,
        properties.readme?.versionUuid,
    ]),
    queryFn: () =>
        downloadFile(
            properties.readme?.uuid ?? '',
            false,
            true,
            properties.readme?.versionUuid,
        ),
    enabled: isPdf,
    // presigned URLs expire; a fresh one for every visit
    staleTime: 0,
    gcTime: 0,
});

async function retryPdfUrl(): Promise<void> {
    await refetchPdfUrl();
}

const missionUuid = useMissionUUID();
const queryClient = useQueryClient();

/** A draft can't be saved into a PDF; the editor shows this instead. */
const PDF_README_MESSAGE =
    'This mission now shows a PDF as its README. Copy your text before you close the editor.';

async function save(
    text: string,
    baseVersion: ReadmeVersion | undefined,
): Promise<void> {
    if (isPdf.value) throw new Error(PDF_README_MESSAGE);
    let saved: Awaited<ReturnType<typeof updateMissionReadme>>;
    try {
        saved = await updateMissionReadme(
            missionUuid.value ?? '',
            text,
            baseVersion === undefined ? null : String(baseVersion),
        );
    } catch (error: unknown) {
        // A 409 is also an edit conflict, which the editor resolves.
        if (
            getErrorStatus(error) === 409 &&
            (await isReadmePdf(missionUuid.value ?? ''))
        )
            throw new Error(PDF_README_MESSAGE);
        throw error;
    }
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

<style scoped>
.mission-info__bar {
    gap: 4px;
}
</style>
