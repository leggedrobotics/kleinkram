<template>
    <div>
        <p v-if="disableScope" class="upload-scope">
            To <b>{{ selectedProject?.name }}</b> /
            <b>{{ selectedMission?.name }}</b>
        </p>
        <ScopeSelector
            v-else
            v-model:project-uuid="selectedProjectUuid"
            v-model:mission-uuid="selectedMissionUuid"
            layout="row"
            :required="true"
        />

        <q-tabs
            v-if="driveImportEnabled"
            v-model="source"
            dense
            no-caps
            align="left"
            :breakpoint="0"
            active-color="button-primary"
            indicator-color="button-primary"
            class="upload-tabs"
        >
            <q-tab name="device" label="From device" />
            <q-tab name="drive" label="From Google Drive" />
        </q-tabs>

        <div v-show="source === 'device'">
            <div
                class="drop-zone"
                :class="{
                    'drop-active': isDragging,
                    'drop-compact': entries.length > 0,
                }"
                role="button"
                tabindex="0"
                aria-label="Add files"
                @click="triggerFileInput"
                @keydown.enter.prevent="triggerFileInput"
                @keydown.space.prevent="triggerFileInput"
                @dragover.prevent="onDragOver"
                @dragleave.prevent="onDragLeave"
                @drop.prevent="onDrop"
            >
                <q-icon
                    v-if="entries.length === 0"
                    name="sym_o_upload_file"
                    size="28px"
                    class="drop-zone-icon"
                />
                <span>
                    Drop files or <span class="drop-zone-browse">browse</span>
                </span>
            </div>
            <div class="upload-hint">
                {{ acceptedExtensionsLabel }} · up to
                {{ MAX_FILE_SIZE_LABEL }} each
            </div>

            <input
                ref="fileInputReference"
                type="file"
                multiple
                style="display: none"
                :accept="acceptedFileTypes"
                @change="handleFileChange"
            />

            <template v-if="entries.length > 0">
                <div class="upload-summary">
                    <span>
                        {{ entries.length }}
                        {{ entries.length === 1 ? 'file' : 'files' }} ·
                        {{ formatSize(totalSize) }}
                    </span>
                    <span v-if="entries.length > 1 && invalidCount > 0">
                        <span class="text-error q-mr-sm">
                            {{ invalidCount }} invalid
                            {{ invalidCount === 1 ? 'file' : 'files' }}
                        </span>
                        <q-btn
                            v-if="fixableCount > 0"
                            flat
                            dense
                            no-caps
                            label="Fix all"
                            class="button-border upload-fix-all"
                            @click="fixAll"
                        />
                    </span>
                </div>

                <ul class="upload-list">
                    <li
                        v-for="entry in entries"
                        :key="entry.id"
                        class="upload-row"
                    >
                        <div class="upload-row__body">
                            <q-input
                                v-if="entry.editing"
                                no-error-icon
                                :model-value="entry.namePart"
                                dense
                                outlined
                                autofocus
                                :suffix="entry.extension"
                                :error="entry.errors.length > 0"
                                :error-message="entry.errors[0]"
                                :hint="`${entry.namePart.length} / ${FILENAME_MAX_LENGTH} characters`"
                                hide-bottom-space
                                :aria-label="`New name for ${entry.file.name}`"
                                @update:model-value="
                                    (value) => setNamePart(entry.id, value)
                                "
                                @keydown.enter.prevent="
                                    () => finishEditing(entry)
                                "
                                @keydown.esc.prevent="
                                    () => finishEditing(entry)
                                "
                                @blur="() => finishEditing(entry)"
                            />
                            <template v-else>
                                <div class="upload-row__name">
                                    {{ entry.fullName }}
                                </div>
                                <div
                                    v-if="entry.reason"
                                    class="upload-row__note text-error"
                                >
                                    {{ entry.reason }}
                                    <template v-if="entry.canRename">
                                        ·
                                        <button
                                            type="button"
                                            class="upload-link"
                                            @click="() => startEditing(entry)"
                                        >
                                            Edit
                                        </button>
                                    </template>
                                </div>
                                <div
                                    v-else-if="entry.renamed"
                                    class="upload-row__note"
                                >
                                    Renamed from “{{ entry.file.name }}” ·
                                    <button
                                        type="button"
                                        class="upload-link"
                                        @click="() => undoRename(entry.id)"
                                    >
                                        Undo
                                    </button>
                                </div>
                                <q-btn
                                    v-if="
                                        entries.length === 1 && entry.suggestion
                                    "
                                    unelevated
                                    no-caps
                                    dense
                                    class="bg-button-secondary text-on-color upload-rename"
                                    :label="`Rename to ${shortName(entry.suggestion)}`"
                                    @click="() => applySuggestion(entry)"
                                />
                            </template>
                        </div>
                        <span class="upload-row__size">
                            {{ formatSize(entry.file.size) }}
                        </span>
                        <q-btn
                            v-if="
                                !entry.editing &&
                                !entry.reason &&
                                entry.canRename
                            "
                            flat
                            dense
                            round
                            size="sm"
                            icon="sym_o_edit"
                            color="grey-8"
                            :aria-label="`Rename ${entry.fullName}`"
                            @click="() => startEditing(entry)"
                        >
                            <q-tooltip>Rename</q-tooltip>
                        </q-btn>
                        <q-btn
                            flat
                            dense
                            round
                            size="sm"
                            icon="sym_o_close"
                            color="grey-8"
                            :aria-label="`Remove ${entry.fullName}`"
                            @click="() => removeFile(entry.id)"
                        />
                    </li>
                </ul>
            </template>
        </div>

        <div v-show="source === 'drive'">
            <q-input
                v-model="driveUrl"
                no-error-icon
                outlined
                dense
                clearable
                class="q-mt-md"
                aria-label="Google Drive link"
                placeholder="Google Drive file or folder link"
                :rules="driveUrlRules"
            />
        </div>
    </div>
</template>

<script setup lang="ts">
import type { FlatMissionDto } from '@kleinkram/api-dto/types/mission/mission.dto';
import type { ProjectDto } from '@kleinkram/api-dto/types/project/base-project.dto';
import type { FileUploadDto } from '@kleinkram/api-dto/types/upload.dto';
import {
    FILE_EXTENSIONS,
    FILENAME_MAX_LENGTH,
    getFileNameValidationError,
    isValidGoogleDriveUrl,
    splitFileName,
    suggestFileName,
} from '@kleinkram/validation/frontend';
import { useQueryClient } from '@tanstack/vue-query';
import ScopeSelector from 'components/common/scope-selector.vue';
import { useSystemSettings } from 'src/composables/use-foxglove-preview';
import { useScopeSelection } from 'src/composables/use-scope-selection';
import { createFileAction, driveUpload } from 'src/services/file-service';
import { formatSize } from 'src/services/general-formatting';
import { notify } from 'src/services/notify';
import { computed, Ref, ref, watch } from 'vue';
import { useRouter } from 'vue-router';

const emit = defineEmits([
    'update:ready',
    'update:hasErrors',
    'update:hasFiles',
    'update:uploadLabel',
    'update:blockedReason',
]);

const props = withDefaults(
    defineProps<{
        mission: FlatMissionDto | undefined;
        uploads: Ref<FileUploadDto[]>;
        disableScope?: boolean;
        initialFiles?: File[];
    }>(),
    {
        disableScope: false,
        initialFiles: () => [],
    },
);

const MAX_FILE_SIZE_BYTES = 50 * 1024 * 1024 * 1024;
const MAX_FILE_SIZE_LABEL = '50 GB';

const acceptedExtensions = FILE_EXTENSIONS;
const acceptedExtensionSet = new Set(acceptedExtensions);
const acceptedFileTypes = acceptedExtensions.join(',');
const acceptedExtensionsLabel = acceptedExtensions.join(' ');

interface FileEntry {
    id: number;
    file: File;
    namePart: string;
    extension: string;
    editing: boolean;
}

interface FileEntryView extends FileEntry {
    fullName: string;
    errors: string[];
    /** the first error, short enough for one line under the name */
    reason: string | undefined;
    /** a valid name the file can be renamed to with one click */
    suggestion: string | undefined;
    canRename: boolean;
    renamed: boolean;
}

let nextEntryId = 0;
const toEntry = (file: File): FileEntry => {
    const { name, extension } = splitFileName(file.name);
    return {
        id: nextEntryId++,
        file,
        namePart: name,
        // `REC.MCAP` is uploaded as `REC.mcap`: the server only accepts lowercase extensions
        extension: acceptedExtensionSet.has(extension.toLowerCase())
            ? extension.toLowerCase()
            : extension,
        editing: false,
    };
};

const rawEntries = ref<FileEntry[]>(
    props.initialFiles.map((file) => toEntry(file)),
);
const driveUrl = ref('');
const source = ref<'device' | 'drive'>('device');

// hidden until the settings say the operator turned the import on
const { data: systemSettings } = useSystemSettings();
const driveImportEnabled = computed(
    () => systemSettings.value?.googleDriveImportEnabled === true,
);
watch(driveImportEnabled, (enabled) => {
    if (!enabled) source.value = 'device';
});

const driveUrlRules = computed(() => [
    (value: string) =>
        isValidGoogleDriveUrl(value) ||
        'Invalid Google Drive link (must be a file/folder link or ID)',
]);

const hasValidExtension = (extension: string): boolean =>
    acceptedExtensionSet.has(extension.toLowerCase());

// the rules of `packages/validation/src/filename.validation.ts`, as on the server
const nameErrors = (fullName: string): string[] => {
    const error = getFileNameValidationError(fullName);
    return error === undefined ? [] : [error];
};

const BRACKETS = new Set(['(', ')', '[', ']', '{', '}']);

const joinWithAnd = (parts: string[]): string =>
    parts.length <= 1
        ? (parts[0] ?? '')
        : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1) ?? ''}`;

/** What is wrong with a file name, in a few words */
const shortNameReason = (namePart: string, extension: string): string => {
    const invalid = [...new Set(namePart.match(/[^\w.-]/g))];
    if (invalid.length > 0) {
        const spaces = invalid.filter((c) => c === ' ').length;
        const brackets = invalid.filter((c) => BRACKETS.has(c)).length;
        const others = invalid.filter((c) => c !== ' ' && !BRACKETS.has(c));
        const parts: string[] = [];
        if (spaces > 0)
            parts.push(
                parts.length === 0 && brackets === 0 && others.length === 0
                    ? 'a space'
                    : 'spaces',
            );
        if (brackets > 0) parts.push('brackets');
        if (others.length > 0)
            parts.push(others.map((c) => `“${c}”`).join(' '));
        return `Contains ${joinWithAnd(parts)}`;
    }
    if (extension !== extension.toLowerCase())
        return 'Extension must be lowercase';
    if (/^[.-]/.test(namePart)) return 'Starts with “.” or “-”';
    if (namePart.length > FILENAME_MAX_LENGTH)
        return `Longer than ${String(FILENAME_MAX_LENGTH)} characters`;
    return getFileNameValidationError(namePart + extension) ?? '';
};

const entries = computed<FileEntryView[]>(() => {
    const nameCounts = new Map<string, number>();
    for (const entry of rawEntries.value) {
        const fullName = entry.namePart + entry.extension;
        nameCounts.set(fullName, (nameCounts.get(fullName) ?? 0) + 1);
    }

    return rawEntries.value.map((entry) => {
        const fullName = entry.namePart + entry.extension;
        const canRename = hasValidExtension(entry.extension);
        const errors: string[] = [];
        let reason: string | undefined;
        let suggestion: string | undefined;

        if (!canRename) {
            reason = 'Unsupported file type';
            errors.push(
                `Unsupported file type. Accepted: ${acceptedExtensionsLabel}`,
            );
        } else if (entry.file.size === 0) {
            reason = 'File is empty';
            errors.push(reason);
        } else if (entry.file.size > MAX_FILE_SIZE_BYTES) {
            reason = `Larger than ${MAX_FILE_SIZE_LABEL}: upload it with the CLI`;
            errors.push(reason);
        } else {
            const problems = nameErrors(fullName);
            if (problems.length > 0) {
                errors.push(...problems);
                reason = shortNameReason(entry.namePart, entry.extension);
                suggestion = suggestFileName(fullName);
            } else if ((nameCounts.get(fullName) ?? 0) > 1) {
                reason = 'Same name as another file';
                errors.push('Another selected file has the same name');
            }
        }

        return {
            ...entry,
            fullName,
            errors,
            reason: entry.editing ? undefined : reason,
            suggestion,
            canRename,
            renamed: fullName !== entry.file.name,
        };
    });
});

const totalSize = computed(() =>
    rawEntries.value.reduce((sum, entry) => sum + entry.file.size, 0),
);
const invalidCount = computed(
    () => entries.value.filter((entry) => entry.errors.length > 0).length,
);
const validEntries = computed(() =>
    entries.value.filter((entry) => entry.errors.length === 0),
);
const fixableCount = computed(
    () =>
        entries.value.filter((entry) => entry.suggestion !== undefined).length,
);

const uploadingFiles = ref<Record<string, Record<string, string>>>({});
const queryClient = useQueryClient();
const router = useRouter();

const selectedProjectUuid = ref<string | undefined>(
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    props.mission?.project?.uuid,
);
const selectedMissionUuid = ref<string | undefined>(props.mission?.uuid);

const { projects, missions } = useScopeSelection(
    selectedProjectUuid,
    selectedMissionUuid,
);

const selectedProject = computed((): ProjectDto | undefined => {
    if (props.mission?.project) return props.mission.project;
    return projects.value.find((p) => p.uuid === selectedProjectUuid.value);
});

const selectedMission = computed((): FlatMissionDto | undefined => {
    if (props.mission) return props.mission;
    return missions.value.find((m) => m.uuid === selectedMissionUuid.value);
});

const driveUrlValid = computed(
    () => driveUrl.value !== '' && isValidGoogleDriveUrl(driveUrl.value),
);

const ready = computed(() => {
    if (!selectedProject.value || !selectedMission.value) return false;
    return source.value === 'device'
        ? validEntries.value.length > 0
        : driveUrlValid.value;
});

// long recording names differ at the end, so the start is cut off
const shortName = (name: string): string =>
    name.length > 32 ? `…${name.slice(-30)}` : name;

const plural = (count: number, word: string): string =>
    `${String(count)} ${word}${count === 1 ? '' : 's'}`;

/** The label of the dialog's upload button */
const uploadLabel = computed(() => {
    if (source.value === 'drive') return 'Import';
    const count = validEntries.value.length;
    if (count === 0) return 'Upload';
    return invalidCount.value > 0
        ? `Upload ${plural(count, 'valid file')}`
        : `Upload ${plural(count, 'file')}`;
});

/** Why the upload button is disabled, shown next to it */
const blockedReason = computed(() => {
    if (!selectedProject.value || !selectedMission.value)
        return 'Choose a mission';
    if (source.value === 'drive')
        return driveUrlValid.value ? '' : 'Paste a Google Drive link';
    if (entries.value.length === 0) return 'Add files to upload';
    if (validEntries.value.length === 0)
        return `Fix ${plural(invalidCount.value, 'file')} to upload`;
    return '';
});

watch(
    () => ready.value,
    (value) => {
        emit('update:ready', value);
    },
    { immediate: true },
);

// files from the device are uploaded from the browser, a Drive link is
// imported by the server
watch(
    () => source.value === 'device' && entries.value.length > 0,
    (value) => {
        emit('update:hasFiles', value);
    },
    { immediate: true },
);

// nothing selected can be uploaded
const hasErrors = computed(() =>
    source.value === 'device'
        ? entries.value.length > 0 && validEntries.value.length === 0
        : driveUrl.value !== '' && !driveUrlValid.value,
);

watch(
    () => hasErrors.value,
    (value) => {
        emit('update:hasErrors', value);
    },
    { immediate: true },
);

const filesToUpload = (): File[] =>
    validEntries.value.map((entry) =>
        entry.renamed
            ? new File([entry.file], entry.fullName, {
                  type: entry.file.type,
                  lastModified: entry.file.lastModified,
              })
            : entry.file,
    );

const createFile = async (): Promise<void> => {
    if (!selectedMission.value || !selectedProject.value) return;
    if (!ready.value) return;

    if (source.value === 'drive') {
        const success = await driveUpload(selectedMission.value, driveUrl);
        if (success) {
            notify.success('Google Drive upload started', {
                caption: 'Check the progress on the Uploads page',
                // stays until it is dismissed, so the link can be followed
                timeout: 0,
                actions: [
                    {
                        label: 'Go to uploads',
                        color: 'white',
                        handler: () => {
                            void router.push('/upload');
                        },
                    },
                    {
                        label: 'Dismiss',
                        color: 'white',
                        handler: () => {
                            /* dismiss */
                        },
                    },
                ],
            });
        }
        return;
    }

    await createFileAction(
        selectedMission.value,
        selectedProject.value,
        filesToUpload(),
        queryClient,
        uploadingFiles,
        // @ts-ignore
        props.uploads,
    );
};

defineExpose({
    createFileAction: createFile,
});

watch(
    uploadLabel,
    (value) => {
        emit('update:uploadLabel', value);
    },
    {
        immediate: true,
    },
);
watch(
    blockedReason,
    (value) => {
        emit('update:blockedReason', value);
    },
    {
        immediate: true,
    },
);

const isDragging = ref(false);
const fileInputReference = ref<HTMLInputElement>();

const triggerFileInput = () => {
    fileInputReference.value?.click();
};

const handleFileChange = (event: Event) => {
    const target = event.target as HTMLInputElement;
    if (target.files) {
        addFiles(target.files);
    }
    // Reset to allow re-selection of the same file
    target.value = '';
};

const onDragOver = () => {
    isDragging.value = true;
};

const onDragLeave = () => {
    isDragging.value = false;
};

const onDrop = (event: DragEvent) => {
    isDragging.value = false;
    const dt = event.dataTransfer;
    if (dt?.files) {
        addFiles(dt.files);
    }
};

const addFiles = (fileList: FileList) => {
    const known = new Set(
        rawEntries.value.map(
            (entry) =>
                `${entry.file.name}:${String(entry.file.size)}:${String(entry.file.lastModified)}`,
        ),
    );
    const newEntries: FileEntry[] = [];
    let skipped = 0;
    for (const file of fileList) {
        const key = `${file.name}:${String(file.size)}:${String(file.lastModified)}`;
        if (known.has(key)) {
            skipped++;
            continue;
        }
        known.add(key);
        newEntries.push(toEntry(file));
    }
    rawEntries.value = [...rawEntries.value, ...newEntries];
    if (skipped > 0) {
        notify.warning(
            `${String(skipped)} file${skipped === 1 ? ' was' : 's were'} already selected and ${skipped === 1 ? 'was' : 'were'} skipped`,
        );
    }
};

const removeFile = (id: number) => {
    rawEntries.value = rawEntries.value.filter((entry) => entry.id !== id);
};

const findRawEntry = (id: number): FileEntry | undefined =>
    rawEntries.value.find((entry) => entry.id === id);

const setNamePart = (id: number, value: string | number | null) => {
    const raw = findRawEntry(id);
    if (raw) raw.namePart = value === null ? '' : String(value);
};

const startEditing = (entry: FileEntryView) => {
    const raw = findRawEntry(entry.id);
    if (raw) raw.editing = true;
};

const finishEditing = (entry: FileEntryView) => {
    const raw = findRawEntry(entry.id);
    if (!raw) return;
    raw.namePart = raw.namePart.trim();
    raw.editing = false;
};

const rename = (id: number, fullName: string) => {
    const raw = findRawEntry(id);
    if (!raw) return;
    const { name, extension } = splitFileName(fullName);
    raw.namePart = name;
    raw.extension = extension;
    raw.editing = false;
};

const applySuggestion = (entry: FileEntryView) => {
    if (entry.suggestion !== undefined) rename(entry.id, entry.suggestion);
};

const fixAll = () => {
    for (const entry of entries.value) applySuggestion(entry);
};

const undoRename = (id: number) => {
    const raw = findRawEntry(id);
    if (!raw) return;
    const original = toEntry(raw.file);
    raw.namePart = original.namePart;
    raw.extension = original.extension;
};
</script>

<style scoped>
.upload-scope {
    margin: 0 0 8px;
    color: #525252;
}

.upload-scope b {
    color: #161616;
    font-weight: 500;
}

.upload-tabs {
    border-bottom: 1px solid #e0e0e0;
    margin-bottom: 16px;
}

.drop-zone {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    border: 1px dashed #c6c6c6;
    border-radius: 8px;
    background-color: #fafafa;
    min-height: 140px;
    padding: 24px;
    cursor: pointer;
    color: #393939;
    text-align: center;
    transition:
        background-color 0.2s,
        border-color 0.2s;
}

.drop-zone:hover,
.drop-zone:focus-visible {
    background-color: #f3f3f3;
    border-color: #8d8d8d;
    outline: none;
}

.drop-zone.drop-active {
    background-color: #edf5ff;
    border-color: #0f62fe;
}

.drop-zone.drop-compact {
    min-height: 0;
    padding: 12px;
}

.drop-zone-icon {
    color: #0f62fe;
}

.drop-zone-browse {
    text-decoration: underline;
    text-underline-offset: 3px;
}

.upload-hint {
    margin-top: 6px;
    color: #6f6f6f;
    font-size: 12px;
}

.upload-summary {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: 36px;
    margin-top: 16px;
    color: #525252;
}

.upload-fix-all {
    padding: 2px 12px;
}

.upload-list {
    list-style: none;
    margin: 4px 0 0;
    padding: 0;
    border-top: 1px solid #e0e0e0;
}

.upload-row {
    display: flex;
    align-items: flex-start;
    gap: 12px;
    padding: 10px 0;
    border-bottom: 1px solid #e0e0e0;
}

.upload-row__body {
    flex: 1;
    min-width: 0;
}

.upload-row__name {
    font-family: monospace;
    font-size: 14px;
    line-height: 1.5rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.upload-row__note {
    font-size: 13px;
    line-height: 1.25rem;
    color: #525252;
}

.upload-row__size {
    flex: none;
    color: #6f6f6f;
    font-size: 13px;
    line-height: 1.5rem;
}

.upload-link {
    padding: 0;
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    text-decoration: underline;
    text-underline-offset: 2px;
    cursor: pointer;
}

.upload-rename {
    margin-top: 8px;
    padding: 4px 12px;
    font-family: monospace;
}
</style>

<style lang="scss">
.q-field__prepend {
    pointer-events: none;
}
</style>
