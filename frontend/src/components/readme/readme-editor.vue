<template>
    <div>
        <div class="row items-center q-mb-sm readme-editor__bar">
            <q-tabs
                v-model="mode"
                dense
                align="left"
                active-color="primary"
                class="text-grey"
            >
                <q-tab name="write" label="Write" style="color: #222" />
                <q-tab name="preview" label="Preview" style="color: #222" />
            </q-tabs>
            <q-space />
            <q-btn
                flat
                no-caps
                class="button-border"
                color="icon-secondary"
                label="Cancel"
                :disable="saving"
                @click="cancel"
            />
            <q-btn
                flat
                no-caps
                class="bg-button-primary text-on-color"
                label="Save"
                :loading="saving"
                :disable="isInvalid"
                @click="save"
            />
        </div>

        <div
            v-if="conflict"
            class="row items-center q-mb-sm readme-editor__conflict"
            role="alert"
        >
            <q-icon name="sym_o_warning" size="20px" class="q-mr-sm" />
            <span>
                {{ conflict.by ?? 'Someone' }} changed the README while you were
                editing.
            </span>
            <q-space />
            <q-btn
                flat
                dense
                no-caps
                color="primary"
                label="View theirs"
                @click="viewTheirs"
            />
            <q-btn
                flat
                dense
                no-caps
                color="primary"
                label="Overwrite"
                :disable="saving || isInvalid"
                @click="overwrite"
            />
        </div>

        <div v-if="errorText" class="text-negative q-mb-sm" role="alert">
            <q-icon name="sym_o_error" /> {{ errorText }}
            <request-id-chip
                v-if="errorRequestId"
                :request-id="errorRequestId"
                class="q-ml-xs"
            />
        </div>

        <div
            v-if="mode === 'write'"
            @paste="onPaste"
            @dragover="onDragOver"
            @drop="onDrop"
        >
            <q-input
                ref="input"
                v-model="content"
                type="textarea"
                outlined
                autofocus
                autogrow
                :readonly="saving"
                bg-color="white"
                aria-label="README in Markdown"
                class="readme-editor__input"
                :error="isTooLong"
                :error-message="tooLongMessage"
                hide-bottom-space
            />
            <div v-if="images" class="text-caption text-grey-7 q-mt-xs">
                Paste or drop images to add them to the mission.
            </div>
        </div>
        <MarkdownViewer v-else :content="content" :images="images" bare />
    </div>
</template>

<script setup lang="ts">
import { README_MAX_LENGTH } from '@kleinkram/shared';
import RequestIdChip from 'components/common/request-id-chip.vue';
import MarkdownViewer from 'components/inspect-file/viewers/markdown-viewer.vue';
import { QInput } from 'quasar';
import type { MarkdownImages } from 'src/composables/use-markdown-images';
import type { DialogError } from 'src/services/error-handling';
import { notify } from 'src/services/notify';
import { readmeImageName } from 'src/services/readme-images';
import { computed, nextTick, ref, useTemplateRef } from 'vue';

const properties = defineProps<{
    saving: boolean;
    /** Set when someone else saved since the edit started. */
    conflict: { by: string | undefined } | undefined;
    error: DialogError;
    /**
     * The images the README can show. Without it, pasted and dropped files
     * are ignored.
     */
    images?: MarkdownImages;
}>();

const emit = defineEmits<{
    save: [];
    overwrite: [];
    viewTheirs: [];
    cancel: [];
    /** Images pasted or dropped, named as the text refers to them. */
    addImages: [files: File[]];
}>();

const errorText = computed(() =>
    typeof properties.error === 'string'
        ? properties.error
        : properties.error.message,
);
const errorRequestId = computed(() =>
    typeof properties.error === 'string'
        ? undefined
        : properties.error.requestId,
);

const save = (): void => {
    emit('save');
};
const overwrite = (): void => {
    emit('overwrite');
};
const viewTheirs = (): void => {
    emit('viewTheirs');
};
const cancel = (): void => {
    emit('cancel');
};

const content = defineModel<string>({ required: true });

const mode = ref<'write' | 'preview'>('write');

const isTooLong = computed(() => content.value.length > README_MAX_LENGTH);
const tooLongMessage = computed(
    () =>
        `${content.value.length.toLocaleString()} of ${README_MAX_LENGTH.toLocaleString()} characters`,
);
const input = useTemplateRef<QInput>('input');

function addImages(files: File[], pasted: boolean): void {
    if (!properties.images || files.length === 0) return;
    const taken = new Set([
        ...(properties.images.files?.keys() ?? []),
        ...(properties.images.pending?.keys() ?? []),
    ]);
    const named: File[] = [];
    const skipped: string[] = [];
    for (const file of files) {
        const name = readmeImageName(file, taken, pasted);
        if (name === undefined) {
            skipped.push(file.name);
            continue;
        }
        taken.add(name);
        named.push(new File([file], name, { type: file.type }));
    }
    if (skipped.length > 0) {
        notify.error(
            `Only PNG, JPEG, WebP and SVG images can be added: ${skipped.join(', ')}`,
        );
    }
    if (named.length === 0) return;
    insertAtCursor(
        named
            .map(
                ({ name }) =>
                    `![${name.slice(0, name.lastIndexOf('.'))}](${name})`,
            )
            .join('\n'),
    );
    emit('addImages', named);
}

function insertAtCursor(text: string): void {
    const textarea = input.value?.getNativeElement() as
        HTMLTextAreaElement | undefined;
    const start = textarea?.selectionStart ?? content.value.length;
    const end = textarea?.selectionEnd ?? content.value.length;
    content.value =
        content.value.slice(0, start) + text + content.value.slice(end);
    void nextTick(() => {
        textarea?.focus();
        textarea?.setSelectionRange(start + text.length, start + text.length);
    });
}

function onPaste(event: ClipboardEvent): void {
    const files = [...(event.clipboardData?.files ?? [])];
    if (!properties.images || files.length === 0) return;
    event.preventDefault();
    addImages(files, true);
}

function onDragOver(event: DragEvent): void {
    if (properties.images && event.dataTransfer?.types.includes('Files'))
        event.preventDefault();
}

function onDrop(event: DragEvent): void {
    const files = [...(event.dataTransfer?.files ?? [])];
    if (!properties.images || files.length === 0) return;
    event.preventDefault();
    addImages(files, false);
}

const isInvalid = computed(
    () => isTooLong.value || content.value.trim() === '',
);
</script>

<style scoped>
.readme-editor__bar {
    gap: 10px;
}

.readme-editor__conflict {
    background: #fff8e1;
    border-left: 3px solid #f1c21b;
    padding: 8px 16px;
    gap: 4px 8px;
}

.readme-editor__input :deep(textarea) {
    font-family: monospace;
    font-size: 13px;
    line-height: 1.6;
    min-height: 320px;
}
</style>
