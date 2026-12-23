<template>
    <div>
        <ReadmeEditor
            v-if="editing"
            v-model="draft"
            :saving="saving"
            :conflict="conflict"
            :error="saveError"
            :images="images"
            @save="save"
            @overwrite="overwrite"
            @view-theirs="viewTheirs"
            @cancel="cancel"
            @add-images="addImages"
        />

        <div
            v-else-if="isLoading"
            class="row items-center q-gutter-sm text-grey-7 q-pa-md"
        >
            <q-spinner-dots size="1.5em" />
            <span>Loading README...</span>
        </div>

        <ReadmeErrorState
            v-else-if="hasError"
            :error="error"
            :retry="retry"
            :is-retrying="isRetrying"
        />

        <template v-else-if="readme">
            <div
                class="row no-wrap items-center q-mb-sm text-grey-8 readme-panel__bar"
            >
                <q-icon name="sym_o_description" size="18px" class="q-mr-xs" />
                <slot name="name">README.md</slot>
                <q-space />
                <span v-if="readme.updatedAt" class="text-grey-7 text-right">
                    Updated {{ formatDate(readme.updatedAt) }}
                    <template v-if="readme.updatedBy">
                        by {{ readme.updatedBy }}
                    </template>
                </span>
                <span v-if="canEdit" class="q-ml-sm">
                    <q-btn
                        flat
                        dense
                        no-caps
                        class="button-border q-px-sm"
                        icon="sym_o_edit"
                        :label="$q.screen.xs ? undefined : 'Edit'"
                        aria-label="Edit README"
                        :disable="isTooLarge"
                        @click="edit"
                    />
                    <q-tooltip v-if="isTooLarge">
                        Too large to edit here. Upload a new version instead.
                    </q-tooltip>
                </span>
            </div>

            <MarkdownViewer
                :content="readme.content"
                :truncated="readme.truncated"
                :images="images"
            />
        </template>

        <div
            v-else-if="canEdit"
            class="column items-center bg-white rounded-borders readme-panel__empty"
        >
            <span class="text-body1 q-mb-md">No README yet</span>
            <app-create-button label="Add README" @click="edit" />
        </div>
    </div>
</template>

<script setup lang="ts">
import { README_MAX_LENGTH } from '@kleinkram/shared';
import AppCreateButton from 'components/common/app-create-button.vue';
import MarkdownViewer from 'components/inspect-file/viewers/markdown-viewer.vue';
import { Dialog, useQuasar } from 'quasar';
import type { MarkdownImages } from 'src/composables/use-markdown-images';
import { useUnsavedChanges } from 'src/composables/use-unsaved-changes';
import ReadmeVersionDialog from 'src/dialogs/readme-version-dialog.vue';
import { formatDate } from 'src/services/date-formating';
import {
    getDialogError,
    getErrorStatus,
    type DialogError,
} from 'src/services/error-handling';
import { notify } from 'src/services/notify';
import { Readme, ReadmeVersion } from 'src/types/readme';
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import ReadmeEditor from './readme-editor.vue';
import ReadmeErrorState from './readme-error-state.vue';

const properties = defineProps<{
    /** Undefined while loading or if there is none. */
    readme: Readme | undefined;
    isLoading: boolean;
    hasError: boolean;
    /** What loading failed with, shown in small type for bug reports. */
    error?: unknown;
    isRetrying?: boolean;
    /** Loads the README again after it could not be loaded. */
    retry?: () => Promise<void>;
    canEdit: boolean;
    /**
     * Saves the text and refreshes `readme`. Fails with 409 if what is saved
     * is not the base version (undefined: no README) anymore.
     */
    saveReadme: (
        content: string,
        baseVersion: ReadmeVersion | undefined,
    ) => Promise<void>;
    /** Loads what is saved right now. */
    loadLatest: () => Promise<Readme | undefined>;
    /** The images the README can show, see `markdown-viewer.vue`. */
    images?: MarkdownImages;
}>();

const emit = defineEmits<{
    /** Whether the editor is open, so the page can keep it on screen. */
    editing: [editing: boolean];
    /** Images pasted or dropped into the editor, to be uploaded. */
    addImages: [files: File[]];
}>();

function addImages(files: File[]): void {
    emit('addImages', files);
}

const $q = useQuasar();

const editing = ref(false);
const draft = ref('');
const saving = ref(false);
const saveError = ref<DialogError>('');

/** The README the draft started from. */
const original = ref<Readme | undefined>();
/** Set when someone else saved since: what they saved. */
const conflict = ref<{ by: string | undefined } | undefined>();
const theirs = ref<Readme | undefined>();

const isTooLarge = computed(
    () =>
        properties.readme !== undefined &&
        (properties.readme.truncated ||
            properties.readme.content.length > README_MAX_LENGTH),
);

const isDirty = computed(
    () => editing.value && draft.value !== (original.value?.content ?? ''),
);
const { confirmDiscard } = useUnsavedChanges(isDirty);

watch(editing, (value) => {
    emit('editing', value);
});
onBeforeUnmount(() => {
    if (editing.value) emit('editing', false);
});

function edit(): void {
    original.value = properties.readme;
    draft.value = properties.readme?.content ?? '';
    conflict.value = undefined;
    theirs.value = undefined;
    saveError.value = '';
    editing.value = true;
}

async function cancel(): Promise<void> {
    if (await confirmDiscard()) editing.value = false;
}

// Overwriting replaces exactly what the conflict showed, not something saved
// after it. If the README is gone by then, it is like adding a first one.
const save = (): Promise<void> => saveOver(original.value);
const overwrite = (): Promise<void> => saveOver(theirs.value);

async function saveOver(base: Readme | undefined): Promise<void> {
    saving.value = true;
    saveError.value = '';
    try {
        await properties.saveReadme(draft.value, base?.version);
        editing.value = false;
        notify.success('README saved');
    } catch (error: unknown) {
        if (getErrorStatus(error) === 409) {
            await showConflict();
        } else {
            saveError.value = getDialogError(error);
        }
    } finally {
        saving.value = false;
    }
}

async function showConflict(): Promise<void> {
    try {
        theirs.value = await properties.loadLatest();
        conflict.value = { by: theirs.value?.updatedBy };
    } catch (error: unknown) {
        saveError.value = getDialogError(error);
    }
}

function viewTheirs(): void {
    Dialog.create({
        component: ReadmeVersionDialog,
        componentProps: { readme: theirs.value },
    });
}
</script>

<style scoped>
.readme-panel__bar {
    gap: 4px;
}

.readme-panel__empty {
    border: 1px solid #e0e0e0;
    padding: 44px 16px;
}
</style>
