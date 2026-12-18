<template>
    <div :class="$q.screen.xs ? 'q-py-md' : 'q-pa-md'">
        <div class="row q-col-gutter-md">
            <!-- State Info -->
            <div class="col-12 col-sm-6">
                <AppInput label="State" :model-value="stateLabel" readonly>
                    <template
                        v-if="
                            action.state === ActionState.PROCESSING ||
                            action.state === ActionState.STARTING
                        "
                        #append
                    >
                        <q-spinner color="primary" size="1em" />
                    </template>
                </AppInput>
            </div>
            <div class="col-12 col-sm-6">
                <AppInput
                    label="State reason"
                    :model-value="action.stateCause || 'N/A'"
                    readonly
                />
            </div>

            <!-- Execution Info -->
            <div class="col-12 col-sm-6">
                <template
                    v-if="action.triggerSource === ActionTriggerSource.MANUAL"
                >
                    <AppInput
                        label="Submitted by"
                        :model-value="action.creator?.name"
                        readonly
                    />
                </template>
                <template v-else>
                    <AppInput
                        label="Triggered by"
                        :model-value="triggerSourceLabel"
                        readonly
                    >
                        <template #append>
                            <q-btn
                                v-if="action.upstreamActionUuid"
                                flat
                                round
                                dense
                                icon="sym_o_account_tree"
                                color="grey-7"
                                aria-label="Open upstream action"
                                @click.stop="openUpstreamAction"
                            >
                                <q-tooltip
                                    >Open the action it ran after</q-tooltip
                                >
                            </q-btn>
                            <q-btn
                                aria-label="Go to triggers"
                                flat
                                round
                                dense
                                icon="sym_o_open_in_new"
                                color="grey-7"
                                @click.stop="goToTriggers"
                            >
                                <q-tooltip>Go to triggers</q-tooltip>
                            </q-btn>
                        </template>
                    </AppInput>
                </template>
            </div>
            <div class="col-12 col-sm-6">
                <AppInput
                    label="Submitted at"
                    :model-value="
                        action.createdAt ? formatDate(action.createdAt) : 'N/A'
                    "
                    readonly
                />
            </div>
            <div class="col-12 col-sm-6">
                <AppInput
                    label="Last updated at"
                    :model-value="
                        action.updatedAt ? formatDate(action.updatedAt) : 'N/A'
                    "
                    readonly
                />
            </div>
            <div class="col-12 col-sm-6">
                <ActionRuntime :action="action" />
            </div>
            <div class="col-12 col-sm-6">
                <AppInput
                    label="Project / Mission"
                    :model-value="`${action.mission?.project?.name} / ${action.mission?.name}`"
                    readonly
                >
                    <template #append>
                        <q-btn
                            aria-label="Go to mission"
                            flat
                            round
                            dense
                            icon="sym_o_open_in_new"
                            color="grey-7"
                            @click.stop="openMission"
                        >
                            <q-tooltip>Go to mission</q-tooltip>
                        </q-btn>
                    </template>
                </AppInput>
            </div>

            <div class="col-12">
                <q-separator class="q-my-sm" />
            </div>

            <!-- What the action reported about itself -->
            <div
                v-if="diagnostics.length > 0 || diagnosticsTruncated"
                class="col-12"
            >
                <ActionDiagnosticsPanel
                    :diagnostics="diagnostics"
                    :truncated="diagnosticsTruncated"
                />
            </div>
            <div
                v-if="diagnostics.length > 0 || diagnosticsTruncated"
                class="col-12"
            >
                <q-separator class="q-my-sm" />
            </div>

            <!-- How the action got to its state -->
            <div v-if="stateHistory.length > 0" class="col-12">
                <ActionStateHistory :entries="stateHistory" />
            </div>
            <div v-if="stateHistory.length > 0" class="col-12">
                <q-separator class="q-my-sm" />
            </div>

            <!-- Artifacts -->
            <div class="col-12">
                <div class="text-h6 q-mb-sm">
                    Artifact files
                    <span class="text-caption text-grey-6 q-ml-sm">
                        (Artifacts are stored for 3 months)
                    </span>
                </div>
                <div class="row items-center q-gutter-x-md">
                    <q-btn
                        v-if="action.artifacts === ArtifactState.UPLOADED"
                        label="Download artifacts"
                        unelevated
                        class="bg-button-secondary text-on-color"
                        icon="sym_o_download"
                        @click="openArtifact"
                    >
                    </q-btn>
                    <div v-else class="text-grey-7">
                        {{ artifactStateText }}
                    </div>
                    <div
                        v-if="action.artifactSize"
                        class="text-caption text-grey-7"
                    >
                        {{ formatBytes(action.artifactSize) }}
                    </div>
                </div>
                <div v-if="showArtifactTree" class="q-mt-md">
                    <ArtifactFileTree :files="action.artifactFiles || []" />
                </div>
            </div>

            <div class="col-12">
                <q-separator class="q-my-sm" />
            </div>

            <!-- Technical Details -->
            <div class="col-12 text-h6">Technical details</div>

            <div class="col-12 col-sm-6">
                <AppInput
                    label="Docker image"
                    :model-value="action.template.imageName"
                    readonly
                >
                    <template v-if="dockerHubUrl" #append>
                        <q-btn
                            aria-label="View on Docker Hub"
                            flat
                            round
                            dense
                            icon="sym_o_open_in_new"
                            color="grey-7"
                            @click.stop="openDockerHub"
                        >
                            <q-tooltip>View on Docker Hub</q-tooltip>
                        </q-btn>
                    </template>
                </AppInput>
            </div>

            <div class="col-12 col-sm-6">
                <AppInput
                    label="Image ID"
                    :model-value="action.image.sha || 'N/A'"
                    readonly
                >
                    <template v-if="action.image.sha" #append>
                        <q-btn
                            aria-label="Copy image ID"
                            flat
                            round
                            dense
                            icon="sym_o_content_copy"
                            color="grey-7"
                            @click.stop="copyImageSha"
                        >
                            <q-tooltip>Copy image ID</q-tooltip>
                        </q-btn>
                        <q-btn
                            flat
                            round
                            dense
                            icon="sym_o_help"
                            color="grey-7"
                            aria-label="About the image ID"
                        >
                            <q-tooltip>
                                The image ID is a hash of the local image JSON
                                configuration.
                            </q-tooltip>
                        </q-btn>
                    </template>
                </AppInput>
            </div>
            <div class="col-12 col-sm-6">
                <AppInput
                    label="Image source"
                    :model-value="
                        action.image.source
                            ? action.image.source === ImageSource.PULLED
                                ? 'Pulled from registry'
                                : action.image.source ===
                                    ImageSource.LOCALLY_BUILT
                                  ? 'Locally built (override)'
                                  : action.image.source ===
                                      ImageSource.LOCALLY_BUILT_LOCAL_ONLY
                                    ? 'Locally built (local only)'
                                    : 'Cached locally'
                            : 'N/A'
                    "
                    readonly
                >
                    <template #append>
                        <q-btn
                            v-if="
                                action.image.source === ImageSource.CACHED ||
                                action.image.source ===
                                    ImageSource.LOCALLY_BUILT ||
                                action.image.source ===
                                    ImageSource.LOCALLY_BUILT_LOCAL_ONLY
                            "
                            flat
                            round
                            dense
                            icon="sym_o_info"
                            color="grey-7"
                            aria-label="About the image source"
                        >
                            <q-tooltip>
                                <div
                                    v-if="
                                        action.image.source ===
                                        ImageSource.CACHED
                                    "
                                >
                                    Local image is up to date with remote image
                                    registry.
                                    <div v-if="action.image.localCreatedAt">
                                        Local build time:
                                        {{
                                            formatDate(
                                                action.image.localCreatedAt,
                                            )
                                        }}
                                    </div>
                                    <div v-if="action.image.remoteCreatedAt">
                                        Remote build time:
                                        {{
                                            formatDate(
                                                action.image.remoteCreatedAt,
                                            )
                                        }}
                                    </div>
                                </div>
                                <div
                                    v-else-if="
                                        action.image.source ===
                                        ImageSource.LOCALLY_BUILT
                                    "
                                >
                                    <div>Local image is newer than remote.</div>
                                    <div v-if="action.image.localCreatedAt">
                                        Local build time:
                                        {{
                                            formatDate(
                                                action.image.localCreatedAt,
                                            )
                                        }}
                                    </div>
                                    <div v-if="action.image.remoteCreatedAt">
                                        Remote build time:
                                        {{
                                            formatDate(
                                                action.image.remoteCreatedAt,
                                            )
                                        }}
                                    </div>
                                </div>
                                <div
                                    v-else-if="
                                        action.image.source ===
                                        ImageSource.LOCALLY_BUILT_LOCAL_ONLY
                                    "
                                >
                                    <div>
                                        Local image built locally but not found
                                        on remote registry.
                                    </div>
                                    <div v-if="action.image.localCreatedAt">
                                        Local build time:
                                        {{
                                            formatDate(
                                                action.image.localCreatedAt,
                                            )
                                        }}
                                    </div>
                                </div>
                            </q-tooltip>
                        </q-btn>
                    </template>
                </AppInput>
            </div>

            <div class="col-12 col-sm-6">
                <AppInput
                    label="Repo digest"
                    :model-value="action.image.repoDigests?.[0] || 'N/A'"
                    readonly
                >
                    <template v-if="action.image.repoDigests?.[0]" #append>
                        <q-btn
                            aria-label="Copy repo digest"
                            flat
                            round
                            dense
                            icon="sym_o_content_copy"
                            color="grey-7"
                            @click.stop="copyRepoDigest"
                        >
                            <q-tooltip>Copy repo digest</q-tooltip>
                        </q-btn>
                        <q-btn
                            flat
                            round
                            dense
                            icon="sym_o_help"
                            color="grey-7"
                            aria-label="About the digest"
                        >
                            <q-tooltip>
                                The "digest" is a hash of the manifest of the
                                image in the Docker registry v2.
                            </q-tooltip>
                        </q-btn>
                    </template>
                </AppInput>
            </div>

            <div class="col-12 col-sm-6">
                <AppInput
                    label="Runner CPU model"
                    :model-value="action.worker?.cpuModel || 'N/A'"
                    readonly
                />
            </div>
            <div class="col-12 col-sm-6">
                <AppInput
                    label="Runner hostname"
                    :model-value="action.worker?.hostname || 'N/A'"
                    readonly
                />
            </div>
        </div>
    </div>
</template>

<script setup lang="ts">
import type { ActionDto } from '@kleinkram/api-dto/types/actions/action.dto';
import {
    ActionFailureOrigin,
    ActionSeverity,
    ActionState,
    ActionTriggerSource,
    ArtifactState,
    ImageSource,
    isTerminalActionState,
} from '@kleinkram/shared';
import ActionDiagnosticsPanel from 'components/actions/action-diagnostics-panel.vue';
import ActionRuntime from 'components/actions/action-runtime.vue';
import ActionStateHistory from 'components/actions/action-state-history.vue';
import ArtifactFileTree from 'components/actions/artifact-file-tree.vue';
import AppInput from 'components/common/app-input.vue';
import { copyToClipboard } from 'quasar';
import {
    useActionDiagnostics,
    useActionStateHistory,
} from 'src/composables/use-actions-queries';
import ROUTES from 'src/router/routes';
import { computed } from 'vue';
import { useRouter } from 'vue-router';

const props = defineProps<{ action: ActionDto }>();
const $router = useRouter();

const isRunning = computed(
    () =>
        props.action.state === ActionState.PROCESSING ||
        props.action.state === ActionState.STARTING,
);

const { data: diagnosticsData } = useActionDiagnostics(
    computed(() => props.action.uuid),
    isRunning,
);

const diagnostics = computed(() => diagnosticsData.value?.data ?? []);

const { data: stateHistoryData } = useActionStateHistory(
    computed(() => props.action.uuid),
    computed(() => props.action.state),
    computed(() => props.action.stateCauseCode),
);
const stateHistory = computed(() => stateHistoryData.value?.data ?? []);
const diagnosticsTruncated = computed(
    () => diagnosticsData.value?.truncated ?? false,
);

/**
 * The state plus the verdict, because "DONE" alone hides the fact that the run
 * had something to say.
 */
const stateLabel = computed(() => {
    if (
        props.action.state === ActionState.DONE &&
        props.action.severity === ActionSeverity.WARNING
    ) {
        return `${props.action.state} (with warnings)`;
    }
    if (props.action.failureOrigin === ActionFailureOrigin.SYSTEM) {
        return `${props.action.state} (Kleinkram, not your action)`;
    }
    return props.action.state;
});

const triggerSourceLabel = computed(() => {
    switch (props.action.triggerSource) {
        case ActionTriggerSource.CRON: {
            return 'Cron schedule';
        }
        case ActionTriggerSource.WEBHOOK: {
            return 'Webhook';
        }
        case ActionTriggerSource.FILE_EVENT: {
            return 'File event';
        }
        case ActionTriggerSource.ACTION_COMPLETED: {
            return 'Completion of another action';
        }
        default: {
            return 'Trigger';
        }
    }
});

const goToTriggers = async (): Promise<void> => {
    await $router.push({
        name: ROUTES.ACTION.routeName,
        params: { tab: 'triggers' },
    });
};

const formatDate = (d: string | Date) => new Date(d).toLocaleString();

const formatBytes = (bytes: number, decimals = 2) => {
    if (!(bytes satisfies number)) return '0 Bytes';

    const k = 1024;
    const dm = Math.max(decimals, 0);
    const sizes = [
        'Bytes',
        'KiB',
        'MiB',
        'GiB',
        'TiB',
        'PiB',
        'EiB',
        'ZiB',
        'YiB',
    ];

    const index = Math.floor(Math.log(bytes) / Math.log(k));

    // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
    return `${Number.parseFloat((bytes / Math.pow(k, index)).toFixed(dm))} ${sizes[index]}`;
};

const artifactStateText = computed(() => {
    if (props.action.state === ActionState.UNPROCESSABLE) {
        return 'Action was unprocessable. No artifacts were generated.';
    }

    // Ended before a container ran (lost access, canceled while pending, a
    // failed image pull): there was never anything to upload.
    const neverRan =
        isTerminalActionState(props.action.state) &&
        props.action.runtime === undefined;
    if (
        neverRan &&
        (props.action.artifacts === ArtifactState.AWAITING_ACTION ||
            props.action.artifacts === ArtifactState.ERROR)
    ) {
        return 'The action never started, so no artifacts were generated.';
    }

    switch (props.action.artifacts) {
        case ArtifactState.EXPIRED: {
            return 'Artifacts expired and deleted';
        }
        case ArtifactState.UPLOADING: {
            return 'Uploading...';
        }
        case ArtifactState.ERROR: {
            return 'Error uploading artifacts';
        }
        case ArtifactState.AWAITING_ACTION: {
            return 'Waiting for action completion...';
        }
        default: {
            return 'N/A';
        }
    }
});

const showArtifactTree = computed(() => {
    if (!props.action.artifactFiles || props.action.artifactFiles.length === 0)
        return false;

    // In case where an empty out folder is the only artifact,
    // we should not display the artifact tree
    return !(
        props.action.artifactFiles.length === 1 &&
        (props.action.artifactFiles[0] === 'out' ||
            props.action.artifactFiles[0] === 'out/')
    );
});

const openArtifact = (): void => {
    if (props.action.artifactUrl) {
        window.open(props.action.artifactUrl, '_blank');
    }
};

const openUpstreamAction = async (): Promise<void> => {
    if (!props.action.upstreamActionUuid) return;
    await $router.push({
        name: ROUTES.ANALYSIS_DETAILS.routeName,
        params: { id: props.action.upstreamActionUuid },
    });
};

const openMission = async (): Promise<void> => {
    await $router.push({
        name: ROUTES.FILES.routeName,
        params: {
            projectUuid: props.action.mission.project.uuid,
            missionUuid: props.action.mission.uuid,
        },
    });
};

const openDockerHub = () => {
    if (dockerHubUrl.value) {
        window.open(dockerHubUrl.value, '_blank');
    }
};

const dockerHubUrl = computed(() => {
    const image = props.action.template.imageName;
    if (
        image.includes('localhost') ||
        image.includes(':5000') ||
        image.includes('ghcr.io')
    )
        return '';

    const parts = image.split('/');
    if (parts.length === 1 && parts[0]) {
        // Official image, e.g. "ubuntu" -> https://hub.docker.com/_/ubuntu
        // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
        return `https://hub.docker.com/_/${parts[0].split(':')[0]}`;
    }
    if (parts.length === 2 && parts[0] && parts[1]) {
        // User image, e.g. "rslethz/kleinkram" -> https://hub.docker.com/r/rslethz/kleinkram
        // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
        return `https://hub.docker.com/r/${parts[0]}/${parts[1].split(':')[0]}`;
    }
    return '';
});

const copyImageSha = () => {
    void copyToClipboard(props.action.image.sha || '');
};

const copyRepoDigest = () => {
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    void copyToClipboard(props.action.image.repoDigests?.[0] ?? '');
};
</script>
