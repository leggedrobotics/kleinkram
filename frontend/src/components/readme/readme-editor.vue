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

        <div v-if="error" class="text-negative q-mb-sm" role="alert">
            <q-icon name="sym_o_error" /> {{ error }}
        </div>

        <q-input
            v-if="mode === 'write'"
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
        <MarkdownViewer v-else :content="content" bare />
    </div>
</template>

<script setup lang="ts">
import { README_MAX_LENGTH } from '@kleinkram/shared';
import MarkdownViewer from 'components/inspect-file/viewers/markdown-viewer.vue';
import { computed, ref } from 'vue';

defineProps<{
    saving: boolean;
    /** Set when someone else saved since the edit started. */
    conflict: { by: string | undefined } | undefined;
    error: string;
}>();

const emit = defineEmits<{
    save: [];
    overwrite: [];
    viewTheirs: [];
    cancel: [];
}>();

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
