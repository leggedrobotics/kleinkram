<template>
    <base-dialog ref="dialogRef" size="lg" cancel-label="Close">
        <template #title>Saved README</template>
        <template #content>
            <MarkdownViewer v-if="readme" :content="readme.content" bare />
            <p v-else class="q-ma-none">The README was deleted.</p>
        </template>
    </base-dialog>
</template>

<script setup lang="ts">
import MarkdownViewer from 'components/inspect-file/viewers/markdown-viewer.vue';
import { useDialogPluginComponent } from 'quasar';
import BaseDialog from 'src/dialogs/base-dialog.vue';
import { Readme } from 'src/types/readme';

defineProps<{ readme: Readme | undefined }>();

const { dialogRef } = useDialogPluginComponent();
</script>
