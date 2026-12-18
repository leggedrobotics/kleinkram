<template>
    <FileHeader
        v-if="file"
        :file="file"
        :insights="insights"
        @download="handleDownload"
        @copy-link="copyDownloadLink"
        @copy-hash="copyHash"
        @copy-uuid="copyUuid"
        @copy-foxglove="copyFoxgloveLink"
    >
        <template #tabs>
            <q-tabs
                :model-value="activeTab"
                align="left"
                active-color="primary"
                dense
                no-caps
                class="text-grey"
                @update:model-value="selectTab"
            >
                <q-tab
                    name="content"
                    :label="
                        displayTopics || logTable || isSbp
                            ? 'Messages'
                            : 'Preview'
                    "
                    style="color: #222"
                />
                <q-tab
                    v-if="logFormat === 'novatel' || isSbp"
                    name="track"
                    label="Track"
                    style="color: #222"
                />
                <q-tab
                    v-if="tumPreview?.trajectory.count"
                    name="poses"
                    no-caps
                    style="color: #222"
                >
                    <div class="row items-center no-wrap">
                        <span>Poses</span>
                        <q-badge
                            color="grey-4"
                            text-color="black"
                            class="q-ml-xs"
                            :label="
                                tumPreview.trajectory.count.toLocaleString(
                                    'en-US',
                                )
                            "
                        />
                    </div>
                </q-tab>
                <q-tab
                    v-if="attachments.length > 0"
                    name="attachments"
                    no-caps
                    style="color: #222"
                >
                    <div class="row items-center no-wrap">
                        <span>Attachments</span>
                        <q-badge
                            color="grey-4"
                            text-color="black"
                            class="q-ml-xs"
                            :label="attachments.length"
                        />
                    </div>
                </q-tab>
                <q-tab
                    v-if="insights"
                    name="details"
                    label="Details"
                    no-caps
                    style="color: #222"
                />
                <q-tab
                    v-if="hasMultipleVersions"
                    name="versions"
                    no-caps
                    style="color: #222"
                >
                    <div class="row items-center no-wrap">
                        <span>Versions</span>
                        <q-badge
                            color="grey-4"
                            text-color="black"
                            class="q-ml-xs"
                            :label="file.versions?.length"
                        />
                    </div>
                </q-tab>
                <q-tab name="audit-log" label="Audit log" style="color: #222" />
            </q-tabs>
        </template>
    </FileHeader>

    <!-- Kept mounted while another tab is open: the previews hold loaded
         messages and expanded rows that should survive a look at the history -->
    <div v-if="file" v-show="activeTab === 'content'" class="q-my-lg">
        <!-- YAML/Text Preview -->
        <div v-if="isYaml" class="q-mb-lg">
            <h2 class="text-h5 text-md-h4 q-mb-md">Content preview</h2>
            <YamlViewer v-if="yamlContent" :content="yamlContent" />
            <div v-else class="row items-center q-gutter-sm text-grey-7">
                <q-spinner-dots size="1.5em" /> <span>Loading content...</span>
            </div>
        </div>

        <!-- TUM Preview -->
        <div v-else-if="isTum" class="q-mb-lg">
            <PreviewFullscreen v-if="tumPreview">
                <template #title>
                    <h2 class="text-h5 text-md-h4 q-my-none">Trajectory</h2>
                </template>
                <TumViewer
                    :trajectory="tumPreview.trajectory"
                    :truncated="tumPreview.truncated"
                    :loaded-bytes="tumPreview.loadedBytes"
                    :size="file.size"
                />
            </PreviewFullscreen>
            <template v-else>
                <h2 class="text-h5 text-md-h4 q-mb-md">Trajectory</h2>
                <div v-if="tumPreview === null" class="text-negative">
                    <q-icon name="sym_o_warning" /> The trajectory could not be
                    loaded.
                </div>
                <div v-else class="row items-center q-gutter-sm text-grey-7">
                    <q-spinner-dots size="1.5em" />
                    <span>Loading content...</span>
                </div>
            </template>
        </div>

        <!-- Markdown Preview -->
        <div v-else-if="isMarkdown" class="q-mb-lg">
            <PreviewFullscreen v-if="textContent">
                <template #title>
                    <h2 class="text-h5 text-md-h4 q-my-none">
                        Content preview
                    </h2>
                </template>
                <MarkdownViewer
                    :content="textContent"
                    :truncated="textTruncated"
                    :images="{ files: missionImages }"
                />
            </PreviewFullscreen>
            <template v-else>
                <h2 class="text-h5 text-md-h4 q-mb-md">Content preview</h2>
                <div class="row items-center q-gutter-sm text-grey-7">
                    <q-spinner-dots size="1.5em" />
                    <span>Loading content...</span>
                </div>
            </template>
        </div>

        <div v-else-if="isPdf" class="q-mb-lg">
            <PdfViewer :url="documentUrl" />
        </div>

        <div v-else-if="isImage" class="q-mb-lg">
            <ImageViewer
                :url="documentUrl"
                :mime-type="imageMimeType(file.type)"
                :alt="file.filename"
            />
        </div>

        <!-- CSV Preview -->
        <div v-else-if="isCsv" class="q-mb-lg">
            <PreviewFullscreen v-if="textContent">
                <template #title>
                    <h2 class="text-h5 text-md-h4 q-my-none">Table preview</h2>
                </template>
                <CsvViewer :content="textContent" :truncated="textTruncated" />
            </PreviewFullscreen>
            <template v-else>
                <h2 class="text-h5 text-md-h4 q-mb-md">Table preview</h2>
                <div class="row items-center q-gutter-sm text-grey-7">
                    <q-spinner-dots size="1.5em" />
                    <span>Loading content...</span>
                </div>
            </template>
        </div>

        <!-- Logs: the content decides the viewer, see detectLogFormat. The
             message types or levels are stored as topics at ingestion. -->
        <div v-else-if="isLog" class="q-mb-lg">
            <template v-if="logTable && logUrl">
                <!-- An unindexed text log has no levels to show yet; zeros
                     would read as "no errors". -->
                <template v-if="logTable === 'novatel' || logIndexed">
                    <LogFacts
                        :format="logTable"
                        :topics="logTopics"
                        :indexed="logIndexed"
                        :summary="novatel.summary.value"
                        :summary-failed="novatel.failed.value"
                    />
                    <FileTopicTable
                        :topics="logTopics"
                        :is-loading="false"
                        :stats="logStats"
                        :previews="{}"
                        :loading-state="{}"
                        :topic-errors="{}"
                        :labels="
                            logTable === 'novatel'
                                ? {
                                      name: 'Log',
                                      type: 'Format',
                                      search: 'logs',
                                  }
                                : { name: 'Level', search: 'levels' }
                        "
                        :hide-type="logTable === 'text'"
                        :per-minute="logTable === 'text'"
                    >
                        <template #preview="{ row }">
                            <PreviewFullscreen>
                                <template #title>
                                    <span class="text-subtitle2 text-grey-8">
                                        {{ row.name }}
                                    </span>
                                </template>
                                <LogTopicPreview
                                    :url="logUrl"
                                    :size="file.size"
                                    :format="logTable"
                                    :topic="row.name"
                                    :count="row.nrMessages"
                                />
                            </PreviewFullscreen>
                        </template>
                    </FileTopicTable>
                </template>
                <div
                    v-if="!logIndexed"
                    class="q-mt-sm text-caption text-grey-7 row items-center q-gutter-x-xs"
                >
                    <q-icon name="sym_o_info" />
                    <span>
                        Uploaded before logs were indexed:
                        {{
                            logTable === 'text'
                                ? 'levels and counts appear'
                                : 'counts and coverage appear'
                        }}
                        once it has been read in full.
                    </span>
                </div>
                <template v-if="logTable === 'text'">
                    <PreviewFullscreen class="q-mt-lg">
                        <template #title>
                            <h3 class="text-h6 text-md-h5 q-my-none">
                                All lines
                            </h3>
                        </template>
                        <TextLogViewer :url="logUrl" :size="file.size" />
                    </PreviewFullscreen>
                </template>
            </template>
            <div
                v-else-if="logFormat === 'unknown'"
                class="text-center q-pa-xl q-px-md bg-grey-1 rounded-borders border-dashed text-grey-7"
            >
                <q-icon name="sym_o_description" size="4em" class="q-mb-md" />
                <div class="text-h6 q-mb-sm">
                    No preview for this log format
                </div>
                <q-btn
                    label="Download"
                    color="primary"
                    icon="sym_o_download"
                    unelevated
                    @click="handleDownload"
                />
            </div>
            <div
                v-else-if="logFormat === 'failed'"
                class="text-center q-pa-xl q-px-md bg-grey-1 rounded-borders border-dashed text-grey-7"
            >
                <q-icon name="sym_o_warning" size="4em" class="q-mb-md" />
                <div class="text-h6 q-mb-sm">The log could not be loaded</div>
                <q-btn
                    label="Download"
                    color="primary"
                    icon="sym_o_download"
                    unelevated
                    @click="handleDownload"
                />
            </div>
            <div v-else class="row items-center q-gutter-sm text-grey-7">
                <q-spinner-dots size="1.5em" /> <span>Loading content...</span>
            </div>
        </div>

        <!-- SBP receiver logs: the message types are stored as topics at
             ingestion; fix modes and the track are read here. -->
        <div v-else-if="isSbp" class="q-mb-lg">
            <LogFacts
                format="sbp"
                :topics="sbpTopics"
                :indexed="true"
                :sbp-summary="sbp.summary.value"
                :summary-failed="sbpFailed"
            />
            <FileTopicTable
                :topics="sbpTopics"
                :is-loading="false"
                :stats="topicStats"
                :previews="{}"
                :loading-state="{}"
                :topic-errors="{}"
                :labels="{ name: 'Message', type: 'Type', search: 'messages' }"
            >
                <template #preview>
                    <div class="text-caption text-grey-7">
                        The preview counts SBP messages but does not decode
                        them. Download the file to read them, for example with
                        libsbp.
                    </div>
                </template>
            </FileTopicTable>
        </div>

        <!-- SVO2 Preview -->
        <div v-else-if="isSvo2" class="q-mb-lg">
            <Svo2Viewer :url="svo2Url" @download="handleDownload" />
        </div>

        <!-- Binary/ROS Preview -->
        <div v-else-if="displayTopics">
            <FileTopicTable
                :topics="file.topics"
                :is-loading="isLoading"
                :insights="insights"
                :stats="topicStats"
                :previews="preview.topicPreviews"
                :loading-state="preview.topicLoadingState"
                :topic-errors="preview.topicErrors"
                :sample-cost="preview.sampleCost"
                :open-progress="preview.openProgress.value"
                :topic-indexes="preview.topicIndexes.value"
                @load-preview="preview.fetchTopicMessages"
                @load-range="preview.fetchTopicRange"
                @pause-preview="preview.cancelTopic"
                @load-window="preview.fetchTopicWindow"
                @resume-preview="handleResumePreview"
            />

            <div
                v-if="
                    (preview.dbSchema || isLoading) &&
                    (!file.topics || file.topics.length === 0)
                "
                class="q-mt-lg"
            >
                <h3 class="text-h6 text-md-h5 q-mb-md">SQL schema</h3>
                <div
                    v-if="isLoading"
                    class="row justify-center q-pa-md bg-grey-1 rounded-borders"
                >
                    <q-spinner color="primary" size="2em" />
                    <span class="q-ml-sm">Loading schema...</span>
                </div>
                <div
                    v-else-if="preview.dbSchema?.value"
                    class="bg-grey-1 q-pa-md rounded-borders border-solid code-block"
                >
                    <pre class="q-ma-none text-code" style="overflow-x: auto">{{
                        preview.dbSchema.value
                            ?.replace(/CREATE TABLE/g, '\nCREATE TABLE')
                            .trim()
                    }}</pre>
                </div>
            </div>
        </div>

        <!-- Uploading Placeholder -->
        <div
            v-else-if="file.state === FileState.UPLOADING"
            class="text-center q-pa-xl q-px-md bg-grey-1 rounded-borders border-dashed text-grey-7"
        >
            <q-icon name="sym_o_cloud_upload" size="4em" class="q-mb-md" />
            <div class="text-h6">No preview available while uploading</div>
        </div>

        <!-- Fallback / Unsupported / Error -->
        <div v-else-if="!displayTopics && !isLoading">
            <CorruptedMcapState v-if="isCorruptedMcap" :file="file" />
            <FileErrorState v-else :file="file" />
        </div>

        <div
            v-if="preview.readerError.value"
            class="q-my-md text-negative text-center"
        >
            <q-icon name="sym_o_warning" /> {{ preview.readerError.value }}
        </div>
    </div>

    <div v-if="tumPreview && activeTab === 'poses'" class="q-my-lg">
        <TumPosesTable
            :trajectory="tumPreview.trajectory"
            :truncated="tumPreview.truncated"
            :loaded-bytes="tumPreview.loadedBytes"
        />
    </div>

    <div v-if="file && activeTab === 'attachments'" class="q-my-lg">
        <FileAttachments
            :key="attachmentSource.listingId.value"
            :attachments="attachments"
            :read="attachmentSource.read"
            :unindexed-count="attachmentSource.unindexedCount.value"
        />
    </div>

    <!-- Kept mounted once opened, so coming back to the tab neither reads
         every record again nor folds the rows that were open. -->
    <div
        v-if="file && insights && detailsOpenedFor === file.uuid"
        v-show="activeTab === 'details'"
        class="q-my-lg"
    >
        <FileRecordingDetails :insights="insights" />
        <FileMetadataRecords
            v-if="metadataCount > 0"
            :key="file.uuid"
            :read="preview.readMetadata"
        />
    </div>

    <div
        v-if="file && logFormat === 'novatel' && activeTab === 'track'"
        class="q-my-lg"
    >
        <PreviewFullscreen>
            <NovatelTrack
                :summary="novatel.summary.value"
                :failed="novatel.failed.value"
            />
        </PreviewFullscreen>
    </div>

    <div v-if="file && isSbp && activeTab === 'track'" class="q-my-lg">
        <PreviewFullscreen>
            <SbpTrack :summary="sbp.summary.value" :failed="sbpFailed" />
        </PreviewFullscreen>
    </div>

    <div v-if="file && activeTab === 'versions'" class="q-my-lg">
        <FileVersions :file="file" />
    </div>

    <div v-if="file && activeTab === 'audit-log'" class="q-my-lg">
        <AuditLog
            v-if="events !== undefined"
            :events="events"
            :versions="file.versions ?? []"
            :file-uuid="file.uuid"
            :can-revoke-links="canWrite"
            :has-older="events.count > events.data.length"
            @load-older="loadOlderEvents"
        />
    </div>

    <PageErrorState
        v-if="loadError"
        :error="loadError"
        resource="file"
        :back-to="backTo.to"
        :back-label="backTo.label"
        :is-retrying="isRefetching"
        :retry="refetch"
    />
    <div v-else-if="!file" class="text-center q-pa-md">
        <q-spinner size="3em" color="primary" />
        <div class="text-grey q-mt-sm">Loading file...</div>
    </div>
</template>

<script setup lang="ts">
import type { TopicDto } from '@kleinkram/api-dto/types/topic.dto';
import type { FileTopicStats, LogFormat } from '@kleinkram/shared';
import {
    AccessGroupRights,
    FileState,
    FileType,
    IMAGE_FILE_TYPES,
    LOG_LEVEL_ORDER,
    rebaseSpans,
    storedFileTopicStats,
} from '@kleinkram/shared';
import { copyToClipboard } from 'quasar';
import PageErrorState from 'src/components/common/page-error-state.vue';
import { useMissionImages } from 'src/composables/use-markdown-images';
import { useNovatelSummary } from 'src/composables/use-novatel-summary';
import { useRosmsgPreview } from 'src/composables/use-rosmsg-preview';
import { useRouteTab } from 'src/composables/use-route-tab';
import { useSbpSummary } from 'src/composables/use-sbp-summary';
import { useStoredAttachments } from 'src/composables/use-stored-attachments';
import {
    canModifyFiles,
    useFile,
    useFileEvents,
    useMission,
    usePermissionsQuery,
    useProjectQuery,
    useUser,
} from 'src/hooks/query-hooks';
import {
    useFileUUID,
    useMissionUUID,
    useProjectUUID,
} from 'src/hooks/router-hooks';
import { getErrorMessage } from 'src/services/error-handling';
import { _downloadFile } from 'src/services/generic';
import { imageMimeType } from 'src/services/image-blob';
import { detectRemoteLogFormat, summaryTopics } from 'src/services/log-preview';
import { notify } from 'src/services/notify';
import {
    createDownloadLink,
    downloadFile,
    FILE_EVENTS_PAGE,
    getFoxgloveLink,
} from 'src/services/queries/file';
import { fetchTextPreview } from 'src/services/text-preview';
import type { TumPreview } from 'src/services/tum-preview';
import { fetchTumPreview } from 'src/services/tum-preview';
import { computed, onUnmounted, ref, watch } from 'vue';
import AuditLog from './audit-log.vue';
import CorruptedMcapState from './corrupted-mcap-state.vue';
import FileAttachments from './file-attachments.vue';
import FileErrorState from './file-error-state.vue';
import FileHeader from './file-header.vue';
import FileMetadataRecords from './file-metadata-records.vue';
import FileRecordingDetails from './file-recording-details.vue';
import FileTopicTable from './file-topic-table.vue';
import FileVersions from './file-versions.vue';
import PreviewFullscreen from './viewers/common/preview-fullscreen.vue';
import CsvViewer from './viewers/csv-viewer.vue';
import ImageViewer from './viewers/image-viewer.vue';
import LogFacts from './viewers/log-facts.vue';
import LogTopicPreview from './viewers/log-topic-preview.vue';
import MarkdownViewer from './viewers/markdown-viewer.vue';
import NovatelTrack from './viewers/novatel-track.vue';
import PdfViewer from './viewers/pdf-viewer.vue';
import SbpTrack from './viewers/sbp-track.vue';
import Svo2Viewer from './viewers/svo2-viewer.vue';
import TextLogViewer from './viewers/text-log-viewer.vue';
import TumPosesTable from './viewers/tum-poses-table.vue';
import TumViewer from './viewers/tum-viewer.vue';
import YamlViewer from './viewers/yaml-viewer.vue';

const fileUuid = useFileUUID();
const {
    isLoading,
    data: file,
    error: fileError,
    isRefetching,
    refetch,
} = useFile(fileUuid);

/** A failed refresh keeps the file on screen, only a failed load does not. */
const loadError = computed(() =>
    file.value === undefined ? fileError.value : null,
);

// loaded by the breadcrumbs as well; the way back if the file is gone
const projectUuid = useProjectUUID();
const missionUuid = useMissionUUID();
const { data: project } = useProjectQuery(projectUuid);
const { data: mission } = useMission(missionUuid);
const backTo = computed(() => {
    if (mission.value && projectUuid.value && missionUuid.value)
        return {
            to: {
                name: 'FilesPage',
                params: {
                    projectUuid: projectUuid.value,
                    missionUuid: missionUuid.value,
                    tab: 'files',
                },
            },
            label: mission.value.name,
        };
    if (project.value && projectUuid.value)
        return {
            to: {
                name: 'MissionsPage',
                params: { projectUuid: projectUuid.value },
            },
            label: project.value.name,
        };
    return { to: { name: 'ProjectsPage' }, label: 'All projects' };
});
const eventLimit = ref(FILE_EVENTS_PAGE);
watch(fileUuid, () => {
    eventLimit.value = FILE_EVENTS_PAGE;
});
const { data: events } = useFileEvents(fileUuid, eventLimit);
const loadOlderEvents = (): void => {
    eventLimit.value += FILE_EVENTS_PAGE;
};
const { data: permissions } = usePermissionsQuery();
const { data: me } = useUser();
const canWrite = computed(
    () =>
        file.value !== undefined &&
        canModifyFiles(
            [file.value],
            file.value.mission.uuid,
            file.value.mission.project.uuid,
            AccessGroupRights.WRITE,
            me.value?.uuid,
            permissions.value,
        ),
);

const preview = useRosmsgPreview();

const FILE_TABS = [
    'content',
    'track',
    'poses',
    'attachments',
    'details',
    'versions',
    'audit-log',
] as const;
type FileTab = (typeof FILE_TABS)[number];

// Most files only ever have one version: the tab shows up with the second.
const hasMultipleVersions = computed(
    () => (file.value?.versions?.length ?? 0) > 1,
);

const insights = computed(() => preview.insights.value);
const attachmentSource = useStoredAttachments(
    fileUuid,
    computed(() => file.value?.type === FileType.MCAP),
    {
        attachments: computed(() => insights.value?.attachments ?? []),
        read: preview.readAttachment,
    },
);
const attachments = attachmentSource.attachments;

/**
 * Span, rate and coverage per topic: stored with the file once it has been
 * indexed for them, otherwise read live from the MCAP summary. Bags have no
 * live read, so they show stored statistics or none. Pauses are only known
 * from the live read, and are moved onto the stored time axis when both exist.
 */
const topicStats = computed<FileTopicStats | undefined>(() => {
    const current = file.value;
    if (!current) return;
    const live = insights.value?.topicStats;
    const stored = storedFileTopicStats(current, current.topics);
    if (!stored) return live;
    if (!live) return stored;
    return {
        ...stored,
        pauses: rebaseSpans(live.pauses, live.startTime, stored.startTime),
    };
});
// A record written several times counts once, as in the Metadata tab.
const metadataCount = computed(
    () => new Set(insights.value?.metadataNames).size,
);

const yamlContent = ref<string | undefined>(undefined);
// `null`: the file could not be read
const tumPreview = ref<TumPreview | null | undefined>(undefined);
const textContent = ref<string | undefined>(undefined);
const textTruncated = ref(false);
const svo2Url = ref<string | undefined>(undefined);
const logUrl = ref<string | undefined>(undefined);
const sbpUrl = ref<string | undefined>(undefined);
const sbpUrlFailed = ref(false);
/** Where a PDF or an image is read from. */
const documentUrl = ref<string | undefined>(undefined);
// `failed`: the first bytes could not be read, so the format is not known.
const logFormat = ref<LogFormat | 'failed' | undefined>(undefined);
const isSbp = computed(
    () =>
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        file.value?.type === FileType.SBP && file.value?.state === FileState.OK,
);
// Tracks which file the loaded preview belongs to, so navigating to another
// file clears it instead of showing the previous file's content.
const loadedFileUuid = ref<string | undefined>(undefined);

/**
 * The details tab only exists once the file's index has been read, the
 * attachments tab only if that index lists some, and the track and poses tabs
 * once the file has been read, so a requested tab can be missing for a while
 * or for good. The content tab is always there to fall back to.
 */
const { tab: activeTab } = useRouteTab(FILE_TABS, 'content', {
    // the open attachments belong to their tab, not to a link to another
    dropOnSwitch: ['attachment'],
    isAvailable: (tab) => {
        switch (tab) {
            case 'attachments': {
                return attachments.value.length > 0;
            }
            case 'details': {
                return !!insights.value;
            }
            case 'versions': {
                return hasMultipleVersions.value;
            }
            case 'track': {
                return logFormat.value === 'novatel' || isSbp.value;
            }
            case 'poses': {
                return !!tumPreview.value?.trajectory.count;
            }
            default: {
                return true;
            }
        }
    },
});
const selectTab = (name: FileTab): void => {
    activeTab.value = name;
};
// The file whose details tab has been opened; another file starts closed.
const detailsOpenedFor = ref<string | undefined>(undefined);
watch(
    activeTab,
    (current) => {
        if (current === 'details' && file.value) {
            detailsOpenedFor.value = file.value.uuid;
        }
    },
    { immediate: true },
);
// Leaving a file closes its panel: on return it is only mounted again once
// the tab is opened, by which time the file's reader is ready to read from.
watch(fileUuid, () => {
    detailsOpenedFor.value = undefined;
});

const fileExtension = computed(
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    () => file.value?.filename?.split('.').pop()?.toLowerCase() ?? '',
);
const isCorruptedMcap = computed(
    () =>
        file.value?.state === FileState.CORRUPTED &&
        fileExtension.value === 'mcap',
);
const isYaml = computed(
    () =>
        ['yml', 'yaml'].includes(fileExtension.value) &&
        file.value?.state === FileState.OK,
);
const isTum = computed(
    () =>
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        file.value?.type === FileType.TUM && file.value?.state === FileState.OK,
);
const isMarkdown = computed(
    () =>
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        file.value?.type === FileType.MD && file.value?.state === FileState.OK,
);
/** The images a Markdown file may show: those of its mission. */
const missionImages = useMissionImages(
    computed(() => (isMarkdown.value ? file.value?.mission.uuid : undefined)),
);
const isCsv = computed(
    () =>
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        file.value?.type === FileType.CSV && file.value?.state === FileState.OK,
);
const isLog = computed(
    () =>
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        file.value?.type === FileType.LOG && file.value?.state === FileState.OK,
);
const isPdf = computed(
    () =>
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        file.value?.type === FileType.PDF && file.value?.state === FileState.OK,
);
const isImage = computed(
    () =>
        file.value !== undefined &&
        IMAGE_FILE_TYPES.includes(file.value.type) &&
        file.value.state === FileState.OK,
);
const isSvo2 = computed(
    () =>
        file.value?.type === FileType.SVO2 &&
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        file.value?.state === FileState.OK,
);
const isSupportedBinary = computed(() => {
    if (!file.value) return false;
    return (
        file.value.type === FileType.BAG ||
        file.value.type === FileType.MCAP ||
        file.value.type === FileType.DB3
    );
});
const displayTopics = computed(
    () => file.value?.state === FileState.OK && isSupportedBinary.value,
);

/** NovAtel and text logs list their message types or levels as topics. */
const logTable = computed<'novatel' | 'text' | undefined>(() =>
    logFormat.value === 'novatel' || logFormat.value === 'text'
        ? logFormat.value
        : undefined,
);

const novatel = useNovatelSummary(
    computed(() => (logFormat.value === 'novatel' ? logUrl.value : undefined)),
    computed(() => file.value?.size ?? 0),
);

const sbp = useSbpSummary(
    sbpUrl,
    computed(() => file.value?.size ?? 0),
);
const sbpFailed = computed(() => sbpUrlFailed.value || sbp.failed.value);

/** Message types by count. */
const sbpTopics = computed<TopicDto[]>(() =>
    (file.value?.topics ?? []).toSorted(
        (a, b) => Number(b.nrMessages ?? 0) - Number(a.nrMessages ?? 0),
    ),
);

/** Stored at ingestion; logs uploaded before that wait for the backfill. */
const logIndexed = computed(
    () =>
        (file.value?.topicStatsVersion ?? 0) >= 1 &&
        (file.value?.topics.length ?? 0) > 0,
);

/**
 * Coverage for the log's table. Levels are events, so a quiet stretch is not
 * missing data: text logs show where entries are, without gap warnings.
 */
const logStats = computed<FileTopicStats | undefined>(() => {
    const stats = topicStats.value;
    if (!stats || logTable.value !== 'text') return stats;
    const topics: FileTopicStats['topics'] = {};
    for (const [name, topic] of Object.entries(stats.topics))
        topics[name] = { ...topic, gaps: [] };
    return { ...stats, topics };
});

/**
 * The rows of the log's table: message types by count, levels by severity.
 * Until a NovAtel log is indexed, the head the browser read stands in.
 */
const logTopics = computed<TopicDto[]>(() => {
    const stored = file.value?.topics ?? [];
    if (logTable.value === 'text') {
        const rank = (name: string): number => {
            const index = LOG_LEVEL_ORDER.indexOf(name);
            return index === -1 ? LOG_LEVEL_ORDER.length : index;
        };
        return stored.toSorted((a, b) => rank(a.name) - rank(b.name));
    }
    if (stored.length > 0 || logTable.value !== 'novatel')
        return stored.toSorted(
            (a, b) => Number(b.nrMessages ?? 0) - Number(a.nrMessages ?? 0),
        );
    return summaryTopics(novatel.summary.value);
});

/** The `.log` viewer depends on what its first bytes hold. */
async function loadLogPreview(
    url: string,
    size: number,
    isStale: () => boolean,
): Promise<void> {
    let format: LogFormat | undefined;
    try {
        format = await detectRemoteLogFormat(url, size);
    } catch (error) {
        console.error(error);
    }
    if (isStale()) return;
    logUrl.value = url;
    logFormat.value = format ?? 'failed';
}

// --- Init ---
watch(
    () => file.value,
    async (currentFile) => {
        if (currentFile?.uuid !== loadedFileUuid.value) {
            loadedFileUuid.value = currentFile?.uuid;
            yamlContent.value = undefined;
            tumPreview.value = undefined;
            textContent.value = undefined;
            textTruncated.value = false;
            svo2Url.value = undefined;
            logUrl.value = undefined;
            sbpUrl.value = undefined;
            sbpUrlFailed.value = false;
            logFormat.value = undefined;
            documentUrl.value = undefined;
            preview.reset();
        }

        if (currentFile?.state !== FileState.OK || preview.isReaderReady.value)
            return;

        // Navigating away mid-request must not let a late response overwrite
        // the preview of the file now on screen.
        const requestedUuid = currentFile.uuid;
        const isStale = (): boolean => file.value?.uuid !== requestedUuid;

        try {
            const url = await downloadFile(currentFile.uuid, false, true);
            if (isStale()) return;

            if (isYaml.value) {
                const loaded = await fetchTextPreview(url);
                if (isStale()) return;
                yamlContent.value = loaded?.text ?? 'Error loading content';
            } else if (isTum.value) {
                const loaded = await fetchTumPreview(url);
                if (isStale()) return;
                tumPreview.value = loaded ?? null;
            } else if (isMarkdown.value || isCsv.value) {
                const loaded = await fetchTextPreview(url);
                if (isStale()) return;
                textContent.value = loaded?.text ?? 'Error loading content';
                textTruncated.value = loaded?.truncated ?? false;
            } else if (isLog.value) {
                await loadLogPreview(url, currentFile.size, isStale);
            } else if (isSbp.value) {
                sbpUrlFailed.value = false;
                sbpUrl.value = url;
            } else if (isPdf.value || isImage.value) {
                documentUrl.value = url;
            } else if (isSvo2.value) {
                // For SVO2, we just need the URL to be available for the viewer
                // The viewer will handle the range requests
                svo2Url.value = url;
            } else if (isSupportedBinary.value) {
                let type: 'rosbag' | 'mcap' | 'db3';
                if (currentFile.type === FileType.BAG) type = 'rosbag';
                else if (currentFile.type === FileType.MCAP) type = 'mcap';
                else type = 'db3';
                if (isStale()) return;
                await preview.init(url, type);
            }
        } catch (error_) {
            console.error(error_);
            // The download link itself failed: say so instead of spinning.
            if (isLog.value && !isStale()) logFormat.value = 'failed';
            if (isSbp.value && !isStale()) sbpUrlFailed.value = true;
            // Topics expanded meanwhile wait for a file that will not open
            if (isSupportedBinary.value && !isStale()) preview.reset();
        }
    },
    { immediate: true },
);

onUnmounted(() => {
    preview.reset();
});

// --- Actions ---
const handleDownload = (): Promise<void> =>
    _downloadFile(file.value?.uuid ?? '', file.value?.filename ?? '');
const copyHash = (): Promise<void> => copyToClipboard(file.value?.hash ?? '');
const copyUuid = (): Promise<void> => copyToClipboard(file.value?.uuid ?? '');
async function copyFoxgloveLink(): Promise<void> {
    if (!file.value?.uuid) return;

    try {
        // 1. Fetch the signed proxy URL from the backend
        const link = await getFoxgloveLink(file.value.uuid);

        // 2. Copy to clipboard
        await copyToClipboard(link);

        // 3. Notify user
        notify.success(
            'Foxglove link copied! Paste this URL via "Open remote file" in Foxglove.',
        );
    } catch (foxgloveLinkError: unknown) {
        console.error(foxgloveLinkError);
        notify.error(
            getErrorMessage(
                foxgloveLinkError,
                'Failed to generate Foxglove link',
            ),
        );
    }
}
async function copyDownloadLink(): Promise<void> {
    if (!fileUuid.value) return;
    try {
        const link = await createDownloadLink(fileUuid.value);
        await copyToClipboard(link.url);
        notify.success('Copied: link valid for 7 days');
    } catch (linkError: unknown) {
        notify.error(
            getErrorMessage(linkError, 'Failed to create download link'),
        );
    }
}

function handleResumePreview(t: string, limit: number) {
    void preview.fetchTopicMessages(t, { append: true, limit });
}
</script>

<style scoped>
.text-code {
    font-family: monospace;
    font-size: 13px;
}
/* Code previews scroll inside their own box, the page never scrolls */
.code-block {
    max-width: 100%;
    min-width: 0;
    overflow-x: auto;
}
.border-solid {
    border: 1px solid #e0e0e0;
}
.border-dashed {
    border: 2px dashed #e0e0e0;
}
</style>
