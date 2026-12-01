<template>
    <div>
        <div
            v-if="unusable"
            class="version-banner row items-center no-wrap q-pa-sm q-mb-md"
            role="status"
        >
            <q-icon name="sym_o_warning" size="20px" class="q-mr-sm" />
            <span>
                v{{ unusable.versionNumber }} could not be read, so v{{
                    current?.versionNumber
                }}
                is still current.
                <span v-if="unusable.stateComment" class="text-grey-8">
                    {{ unusable.stateComment }}
                </span>
            </span>
        </div>

        <q-list bordered separator dense class="rounded-borders">
            <q-item
                v-for="version in versions"
                :key="version.uuid"
                class="q-py-sm"
            >
                <q-item-section
                    avatar
                    class="q-pr-none"
                    style="min-width: 56px"
                >
                    <q-chip
                        dense
                        square
                        :color="isCurrent(version) ? 'primary' : 'grey-3'"
                        :text-color="isCurrent(version) ? 'white' : 'grey-8'"
                        :label="`v${version.versionNumber}`"
                        class="q-ma-none text-weight-medium"
                    />
                </q-item-section>

                <q-item-section>
                    <q-item-label>
                        {{ formatDate(version.createdAt, true) }}
                        <span v-if="version.author" class="text-grey-7">
                            &middot; {{ version.author.name }}
                        </span>
                        <q-badge
                            v-if="isCurrent(version)"
                            outline
                            color="primary"
                            label="Current"
                            class="q-ml-xs"
                        />
                        <q-badge
                            v-if="version.keepForever"
                            outline
                            color="grey-8"
                            label="Kept forever"
                            class="q-ml-xs"
                        />
                    </q-item-label>
                    <q-item-label caption class="text-grey-6">
                        {{ formatSize(version.size) }}
                        <span v-if="version.hash">
                            &middot; MD5 {{ version.hash }}
                        </span>
                        <span v-if="expiry(version)">
                            &middot; {{ expiry(version) }}
                        </span>
                    </q-item-label>
                </q-item-section>

                <q-item-section side>
                    <div class="row items-center no-wrap q-gutter-xs">
                        <q-icon
                            :name="getIcon(version.state)"
                            :color="getColorFileState(version.state)"
                            size="xs"
                        >
                            <q-tooltip>
                                {{ getTooltip(version.state) }}
                            </q-tooltip>
                        </q-icon>
                        <q-btn
                            v-if="canRestore(version)"
                            flat
                            dense
                            no-caps
                            label="Restore"
                            class="q-px-sm"
                            @click="() => openRestoreDialog(version)"
                        />
                        <q-btn
                            flat
                            dense
                            round
                            icon="sym_o_download"
                            :disable="!isDownloadable(version)"
                            :aria-label="`Download version ${version.versionNumber}`"
                            @click="() => void download(version)"
                        >
                            <q-tooltip>
                                {{
                                    isDownloadable(version)
                                        ? `Download v${version.versionNumber}`
                                        : 'This version is not available for download'
                                }}
                            </q-tooltip>
                        </q-btn>
                        <q-btn
                            v-if="canWrite"
                            flat
                            dense
                            round
                            icon="sym_o_more_vert"
                            :aria-label="`More for version ${version.versionNumber}`"
                        >
                            <q-menu
                                auto-close
                                anchor="bottom right"
                                self="top right"
                            >
                                <q-list style="min-width: 160px">
                                    <q-item
                                        clickable
                                        @click="() => void toggleKeep(version)"
                                    >
                                        <q-item-section>
                                            {{
                                                version.keepForever
                                                    ? "Don't keep forever"
                                                    : 'Keep forever'
                                            }}
                                        </q-item-section>
                                    </q-item>
                                    <q-item
                                        v-if="canDelete && !isCurrent(version)"
                                        clickable
                                        :disable="version.keepForever"
                                        class="text-negative"
                                        @click="() => openDeleteDialog(version)"
                                    >
                                        <q-item-section>
                                            Delete
                                        </q-item-section>
                                    </q-item>
                                </q-list>
                            </q-menu>
                        </q-btn>
                    </div>
                </q-item-section>
            </q-item>
        </q-list>
        <div class="text-caption text-grey-7 q-mt-xs">
            Older versions are deleted after {{ VERSION_RETENTION_DAYS }} days
            unless kept forever.
        </div>
    </div>
</template>

<script setup lang="ts">
import type { FileVersionDto } from '@kleinkram/api-dto/types/file/file-version.dto';
import type { FileWithTopicDto } from '@kleinkram/api-dto/types/file/file.dto';
import {
    AccessGroupRights,
    FileState,
    VERSION_RETENTION_DAYS,
} from '@kleinkram/shared';
import { useQueryClient } from '@tanstack/vue-query';
import { Notify, useQuasar } from 'quasar';
import ConfirmDialog from 'src/dialogs/confirm-dialog.vue';
import {
    canModifyFiles,
    usePermissionsQuery,
    useUser,
} from 'src/hooks/query-hooks';
import { formatDate } from 'src/services/date-formating';
import { getErrorMessage } from 'src/services/error-handling';
import { formatSize } from 'src/services/general-formatting';
import {
    _downloadFile,
    getColorFileState,
    getIcon,
    getTooltip,
} from 'src/services/generic';
import {
    deleteFileVersion,
    keepFileVersion,
    restoreFileVersion,
} from 'src/services/mutations/file';
import { computed } from 'vue';

const properties = defineProps<{ file: FileWithTopicDto }>();

/** Newest first, matching the order the API returns them in. */
const versions = computed<FileVersionDto[]>(() =>
    (properties.file.versions ?? []).toSorted(
        (a, b) => b.versionNumber - a.versionNumber,
    ),
);

const activeVersionUuid = computed(
    () => properties.file.versionUuid ?? properties.file.activeVersion?.uuid,
);

const current = computed(() =>
    versions.value.find((version) => version.uuid === activeVersionUuid.value),
);
const isCurrent = (version: FileVersionDto): boolean =>
    version.uuid === activeVersionUuid.value;

/** The newest version, if it was not fit to replace the current one. */
const unusable = computed(() => {
    const newest = versions.value[0];
    return newest &&
        !isCurrent(newest) &&
        ([FileState.ERROR, FileState.CORRUPTED] as FileState[]).includes(
            newest.state,
        )
        ? newest
        : undefined;
});

const { data: permissions } = usePermissionsQuery();
const { data: user } = useUser();
const hasRights = (rights: AccessGroupRights): boolean =>
    canModifyFiles(
        [properties.file],
        properties.file.mission.uuid,
        properties.file.mission.project.uuid,
        rights,
        user.value?.uuid,
        permissions.value,
    );
const canWrite = computed(() => hasRights(AccessGroupRights.WRITE));
const canDelete = computed(() => hasRights(AccessGroupRights.DELETE));
const canRestore = (version: FileVersionDto): boolean =>
    canWrite.value && !isCurrent(version) && version.state === FileState.OK;

const DAY_MS = 24 * 60 * 60 * 1000;
const expiry = (version: FileVersionDto): string | undefined => {
    if (!version.expiresAt) return undefined;
    const days = Math.ceil(
        (new Date(version.expiresAt).getTime() - Date.now()) / DAY_MS,
    );
    if (days <= 0) return 'Deleted today';
    return days === 1 ? 'Deleted in 1 day' : `Deleted in ${String(days)} days`;
};

const $q = useQuasar();
const queryClient = useQueryClient();
const refresh = async (): Promise<void> => {
    await queryClient.invalidateQueries({
        predicate: ({ queryKey }) =>
            queryKey[0] === 'files' ||
            queryKey[0] === 'Filtered Files' ||
            queryKey.includes(properties.file.uuid),
    });
};

const openRestoreDialog = (version: FileVersionDto): void => {
    const next = (versions.value[0]?.versionNumber ?? 0) + 1;
    $q.dialog({
        component: ConfirmDialog,
        componentProps: {
            title: `Restore v${version.versionNumber.toString()}`,
            subtitle: properties.file.filename,
            message: `v${version.versionNumber.toString()} becomes current as v${next.toString()}. The other versions stay available.`,
            okLabel: 'Restore',
            action: () =>
                restoreFileVersion(properties.file.uuid, version.uuid),
        },
    }).onOk(() => void refresh());
};

const openDeleteDialog = (version: FileVersionDto): void => {
    $q.dialog({
        component: ConfirmDialog,
        componentProps: {
            title: `Delete v${version.versionNumber.toString()}`,
            subtitle: properties.file.filename,
            message: "This can't be undone.",
            okLabel: 'Delete',
            danger: true,
            action: () => deleteFileVersion(properties.file.uuid, version.uuid),
        },
    }).onOk(() => void refresh());
};

const toggleKeep = async (version: FileVersionDto): Promise<void> => {
    try {
        await keepFileVersion(
            properties.file.uuid,
            version.uuid,
            !version.keepForever,
        );
    } catch (error) {
        Notify.create({
            message: getErrorMessage(error),
            color: 'negative',
            icon: 'sym_o_warning',
        });
    }
    await refresh();
};

const isDownloadable = (version: FileVersionDto): boolean =>
    !(
        [FileState.LOST, FileState.UPLOADING, FileState.CANCELED] as FileState[]
    ).includes(version.state);

const download = async (version: FileVersionDto): Promise<void> => {
    try {
        await _downloadFile(
            properties.file.uuid,
            properties.file.filename,
            version.uuid,
        );
    } catch (error) {
        console.error(error);
        Notify.create({
            message: `Failed to download version ${version.versionNumber.toString()}`,
            color: 'negative',
            icon: 'sym_o_warning',
        });
    }
};
</script>

<style scoped>
.version-banner {
    border: 1px solid #f0c36d;
    border-radius: 4px;
    background: #fff8e6;
}
</style>
