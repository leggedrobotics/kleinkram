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

        <div class="versions">
            <template v-for="{ day, entries } in days" :key="day">
                <h3 class="versions__day">{{ day }}</h3>
                <div class="versions__rows">
                    <div
                        v-for="version in entries"
                        :key="version.uuid"
                        class="version-row"
                    >
                        <span class="version-row__time">
                            {{ timeOf(version) }}
                        </span>
                        <span class="version-row__number">
                            v{{ version.versionNumber }}
                        </span>
                        <div class="version-row__main">
                            <div
                                v-if="
                                    isCurrent(version) ||
                                    version.keepForever ||
                                    version.state !== FileState.OK
                                "
                                class="version-row__tags"
                            >
                                <span
                                    v-if="isCurrent(version)"
                                    class="version-tag version-tag--current"
                                >
                                    Current
                                </span>
                                <span
                                    v-if="version.keepForever"
                                    class="version-tag version-tag--kept"
                                >
                                    <q-icon name="sym_o_keep" size="14px" />
                                    Kept forever
                                </span>
                                <span
                                    v-if="version.state !== FileState.OK"
                                    class="version-row__state"
                                >
                                    <q-icon
                                        :name="getIcon(version.state)"
                                        :color="
                                            getColorFileState(version.state)
                                        "
                                        size="16px"
                                    />
                                    {{ getTooltip(version.state) }}
                                </span>
                            </div>
                            <div class="version-row__meta">
                                <span>{{ formatSize(version.size) }}</span>
                                <span
                                    v-if="version.hash"
                                    class="version-row__hash"
                                >
                                    MD5 {{ version.hash }}
                                </span>
                                <span v-if="expiry(version)">
                                    {{ expiry(version) }}
                                </span>
                            </div>
                        </div>
                        <span class="version-row__by">
                            {{ version.author?.name }}
                        </span>
                        <div class="version-row__actions">
                            <q-btn
                                v-if="canRestore(version)"
                                flat
                                dense
                                no-caps
                                :round="$q.screen.xs"
                                :icon="
                                    $q.screen.xs
                                        ? 'sym_o_settings_backup_restore'
                                        : undefined
                                "
                                :label="$q.screen.xs ? undefined : 'Restore'"
                                :aria-label="`Restore version ${version.versionNumber}`"
                                :class="{ 'q-px-sm': !$q.screen.xs }"
                                @click="() => openRestoreDialog(version)"
                            >
                                <q-tooltip v-if="$q.screen.xs">
                                    Restore v{{ version.versionNumber }}
                                </q-tooltip>
                            </q-btn>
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
                                            @click="
                                                () => void toggleKeep(version)
                                            "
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
                                            v-if="
                                                canDelete && !isCurrent(version)
                                            "
                                            clickable
                                            :disable="version.keepForever"
                                            class="text-negative"
                                            @click="
                                                () => openDeleteDialog(version)
                                            "
                                        >
                                            <q-item-section>
                                                Delete
                                            </q-item-section>
                                        </q-item>
                                    </q-list>
                                </q-menu>
                            </q-btn>
                        </div>
                    </div>
                </div>
            </template>
        </div>
        <div class="versions__note">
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

/** Grouped by the day they were uploaded on, as in the audit log. */
const days = computed(() => {
    const groups: { day: string; entries: FileVersionDto[] }[] = [];
    for (const version of versions.value) {
        const day = formatDate(version.createdAt).split(' ')[0] ?? '';
        const last = groups.at(-1);
        if (last?.day === day) last.entries.push(version);
        else groups.push({ day, entries: [version] });
    }
    return groups;
});
const timeOf = (version: FileVersionDto): string =>
    formatDate(version.createdAt).split(' ')[1] ?? '';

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

/*
 * Laid out like the audit log (audit-log.vue, audit-log-row.vue): a card per
 * day, a row per version. One grid for all of them, so the columns line up
 * across rows and days.
 */
.versions {
    display: grid;
    /*
     * auto: the padding of the rows adds to the first and last column. A long
     * author name wraps instead of squeezing the column before it.
     */
    grid-template-columns: auto auto minmax(8rem, 1fr) fit-content(16rem) auto;
    column-gap: 10px;
}

.versions__day {
    grid-column: 1 / -1;
    margin: 16px 0 6px;
    color: #525252;
    font-size: 12px;
    font-weight: 600;
    line-height: 1.4;
}

.versions__day:first-child {
    margin-top: 0;
}

.versions__rows {
    display: grid;
    grid-column: 1 / -1;
    grid-template-columns: subgrid;
    border: 1px solid #e0e0e0;
    border-radius: 6px;
    background: #ffffff;
}

.version-row {
    display: grid;
    grid-column: 1 / -1;
    grid-template-columns: subgrid;
    align-items: center;
    row-gap: 4px;
    padding: 6px 4px 6px 12px;
}

.version-row + .version-row {
    border-top: 1px solid #eeeeee;
}

.version-row__time,
.version-row__meta {
    color: #6f6f6f;
    font-size: 12px;
}

.version-row__time {
    font-variant-numeric: tabular-nums;
}

.version-row__number {
    font-weight: 600;
    font-variant-numeric: tabular-nums;
}

.version-row__main {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 8px;
    min-width: 0;
}

.version-row__tags,
.version-row__meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 2px 8px;
    min-width: 0;
}

/* a hash has no spaces: let it break instead of pushing the row wider */
.version-row__hash {
    min-width: 0;
    overflow-wrap: anywhere;
}

.version-row__state {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 12px;
}

/* the tones of the file state in file-header.vue */
.version-tag {
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: 3px;
    padding: 1px 8px;
    border-radius: 12px;
    font-size: 12px;
    font-weight: 500;
    line-height: 18px;
    white-space: nowrap;
}

.version-tag--current {
    background: #edf5ff;
    color: #0043ce;
}

.version-tag--kept {
    padding-left: 6px;
    background: #e0e0e0;
    color: #161616;
}

.version-row__by {
    overflow-wrap: anywhere;
    text-align: right;
}

.version-row__actions {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 2px;
}

.versions__note {
    margin-top: 6px;
    color: #6f6f6f;
    font-size: 12px;
}

/*
 * Phones and narrow windows: number, tags and actions on the first line; size,
 * hash and author below, across the whole width.
 */
@media (max-width: 767px) {
    .versions {
        grid-template-columns: auto auto minmax(0, 1fr) auto;
    }

    .version-row__main {
        display: contents;
    }

    .version-row__time {
        grid-row: 1;
        grid-column: 1;
    }

    .version-row__number {
        grid-row: 1;
        grid-column: 2;
    }

    .version-row__tags {
        grid-row: 1;
        grid-column: 3;
    }

    .version-row__actions {
        grid-row: 1;
        grid-column: 4;
    }

    .version-row__meta {
        grid-row: 2;
        grid-column: 2 / -1;
    }

    .version-row__by {
        grid-row: 3;
        grid-column: 2 / -1;
        font-size: 12px;
        text-align: left;
    }
}

/*
 * Small phones: next to the three round buttons, a tag such as "Kept forever"
 * no longer fits on the first line, and tags don't wrap. Give them a line of
 * their own.
 */
@media (max-width: 399px) {
    .version-row__tags {
        grid-row: 2;
        grid-column: 2 / -1;
    }

    .version-row__meta {
        grid-row: 3;
    }

    .version-row__by {
        grid-row: 4;
    }
}
</style>
