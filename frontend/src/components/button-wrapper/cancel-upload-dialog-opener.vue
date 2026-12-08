<template>
    <div v-if="canCancel" class="cursor-pointer" @click="openCancelDialog">
        <slot />
    </div>
</template>
<script setup lang="ts">
import type { FileWithTopicDto } from '@kleinkram/api-dto/types/file/file.dto';
import { AccessGroupRights, FileState } from '@kleinkram/shared';
import { useQueryClient } from '@tanstack/vue-query';
import { Notify, useQuasar } from 'quasar';
import ConfirmDialog from 'src/dialogs/confirm-dialog.vue';
import {
    canModifyFiles,
    usePermissionsQuery,
    useUser,
} from 'src/hooks/query-hooks';
import { formatDate } from 'src/services/date-formating';
import { cancelUploads } from 'src/services/mutations/file';
import { computed } from 'vue';

const { file } = defineProps<{ file: FileWithTopicDto }>();

const $q = useQuasar();
const client = useQueryClient();
const { data: permissions } = usePermissionsQuery();
const { data: user } = useUser();

/**
 * The version still waiting for its content. The file list carries no
 * versions, but there only a first version can be uploading, and that one
 * was started by the creator of the file.
 */
const pending = computed(() => {
    const version = file.versions?.find(
        ({ state }) => state === FileState.UPLOADING,
    );
    if (version)
        return {
            uuid: version.uuid,
            uploader: version.author ?? undefined,
            startedAt: version.createdAt,
        };
    if (file.state !== FileState.UPLOADING) return;
    return {
        uuid: file.versionUuid ?? file.uuid,
        uploader: file.creator,
        startedAt: file.createdAt,
    };
});

const canCancel = computed(
    () =>
        pending.value !== undefined &&
        canModifyFiles(
            [{ creator: pending.value.uploader }],
            file.mission.uuid,
            file.mission.project.uuid,
            AccessGroupRights.DELETE,
            user.value?.uuid,
            permissions.value,
        ),
);

const openCancelDialog = (): void => {
    const upload = pending.value;
    if (!canCancel.value || upload === undefined) return;
    const startedBy =
        upload.uploader === undefined
            ? ''
            : ` by ${upload.uploader.uuid === user.value?.uuid ? 'you' : upload.uploader.name}`;
    $q.dialog({
        component: ConfirmDialog,
        componentProps: {
            title: 'Cancel upload',
            subtitle: file.filename,
            message: `Started${startedBy}, ${formatDate(upload.startedAt)}.`,
            okLabel: 'Cancel upload',
            cancelLabel: 'Keep',
            danger: true,
            action: () => cancelUploads([upload.uuid], file.mission.uuid),
        },
    }).onOk(() => {
        Notify.create({
            message: 'Upload canceled',
            color: 'positive',
            timeout: 2000,
            position: 'bottom',
        });
        void client.invalidateQueries({
            predicate: ({ queryKey }) =>
                queryKey[0] === 'files' ||
                queryKey[0] === 'file' ||
                queryKey[0] === 'Filtered Files',
        });
    });
};
</script>
