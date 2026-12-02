<template>
    <base-dialog ref="dialogRef" size="sm" hide-cancel>
        <template #title>
            {{
                filenames.length === 1
                    ? '1 file already exists'
                    : `${String(filenames.length)} files already exist`
            }}
        </template>
        <template #content>
            <ul class="q-mt-none existing-files">
                <li v-for="filename in filenames.slice(0, 5)" :key="filename">
                    {{ filename }}
                </li>
                <li v-if="filenames.length > 5">
                    and {{ filenames.length - 5 }} more
                </li>
            </ul>
            <p class="q-ma-none">
                Older versions are deleted after
                {{ VERSION_RETENTION_DAYS }} days unless kept forever.
            </p>
        </template>
        <template #footer-start>
            <q-btn
                flat
                no-caps
                label="Skip"
                class="button-border"
                @click="skip"
            />
            <q-btn
                flat
                no-caps
                label="Rename"
                class="button-border q-ml-sm"
                @click="rename"
            />
        </template>
        <template #actions>
            <q-btn
                flat
                no-caps
                :label="
                    filenames.length === 1
                        ? 'Upload as new version'
                        : 'Upload as new versions'
                "
                class="bg-button-primary"
                @click="uploadAsNewVersion"
            />
        </template>
    </base-dialog>
</template>

<script setup lang="ts">
/** Asks what to do with files whose name exists in the target mission. */
import { VERSION_RETENTION_DAYS } from '@kleinkram/shared';
import { useDialogPluginComponent } from 'quasar';
import BaseDialog from 'src/dialogs/base-dialog.vue';

defineEmits([...useDialogPluginComponent.emits]);
const { filenames } = defineProps<{ filenames: string[] }>();
const { dialogRef, onDialogOK } = useDialogPluginComponent();

const skip = (): void => {
    onDialogOK('skip');
};
const rename = (): void => {
    onDialogOK('rename');
};
const uploadAsNewVersion = (): void => {
    onDialogOK('new-version');
};
</script>

<style scoped>
.existing-files {
    overflow-wrap: anywhere;
}
</style>
