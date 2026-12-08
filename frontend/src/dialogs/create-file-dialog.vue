<template>
    <base-dialog
        ref="dialogRef"
        size="lg"
        :error="clockBlocksUpload ? CLOCK_OUT_OF_SYNC_MESSAGE : ''"
    >
        <template #title>Upload Files</template>

        <template #content>
            <create-file
                ref="createFileReference"
                v-model:ready="ready"
                v-model:has-files="hasFiles"
                v-model:upload-label="uploadLabel"
                v-model:blocked-reason="blockedReason"
                :mission="mission"
                :uploads="uploads"
                :disable-scope="!!mission"
                :initial-files="initialFiles ?? []"
            />
        </template>

        <template v-if="blockedReason" #footer-start>
            <span class="upload-blocked-reason">{{ blockedReason }}</span>
        </template>

        <template #actions>
            <q-btn
                no-caps
                flat
                :label="uploadLabel"
                class="bg-button-primary"
                :disable="!ready || clockBlocksUpload"
                @click="createFileAction"
            />
        </template>
    </base-dialog>
</template>

<script setup lang="ts">
import type { FlatMissionDto } from '@kleinkram/api-dto/types/mission/mission.dto';
import type { FileUploadDto } from '@kleinkram/api-dto/types/upload.dto';
import CreateFile from 'components/create-file.vue';
import { useDialogPluginComponent } from 'quasar';
import BaseDialog from 'src/dialogs/base-dialog.vue';
import {
    CLOCK_OUT_OF_SYNC_MESSAGE,
    isClockOutOfSync,
} from 'src/services/clock-skew';
import { computed, Ref, ref } from 'vue';

const createFileReference = ref<InstanceType<typeof CreateFile> | undefined>(
    undefined,
);
const ready = ref(false);
const hasFiles = ref(false);
// only uploads from the device are signed with the local clock; a Drive
// import runs on the server
const clockBlocksUpload = computed(
    () => hasFiles.value && isClockOutOfSync.value,
);

const { dialogRef, onDialogOK } = useDialogPluginComponent();

const uploadLabel = ref('Upload');
const blockedReason = ref('');

defineProps<{
    mission?: FlatMissionDto;
    uploads: Ref<FileUploadDto[]>;
    initialFiles?: File[];
}>();

const createFileAction = (): void => {
    if (createFileReference.value === undefined) return;
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    if (createFileReference.value) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access
        (createFileReference.value as any).createFileAction();
    }
    onDialogOK();
};
</script>

<style scoped>
.upload-blocked-reason {
    color: #525252;
}
</style>
