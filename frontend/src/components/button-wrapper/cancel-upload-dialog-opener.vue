<template>
    <div v-if="canCancel" class="cursor-pointer" @click="openCancelDialog">
        <slot />
    </div>
</template>
<script setup lang="ts">
import type { FileWithTopicDto } from '@kleinkram/api-dto/types/file/file.dto';
import { AccessGroupRights, FileState, UserRole } from '@kleinkram/shared';
import { useQueryClient } from '@tanstack/vue-query';
import { Notify, useQuasar } from 'quasar';
import ConfirmDialog from 'src/dialogs/confirm-dialog.vue';
import {
    getEffectiveMissionRights,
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
 * The version still waiting for its content. Rows of the file list carry no
 * `pendingVersion`, but there only a first version can be uploading, and
 * that one was started by the creator of the file. A copy in progress also
 * waits for its content; it ends by deleting the file.
 */
const pending = computed(() => {
    const version =
        file.pendingVersion ??
        (file.state === FileState.UPLOADING ? file.activeVersion : undefined);
    if (!version || version.copying) return;
    return {
        uuid: version.uuid,
        uploader:
            version.author ??
            (version.versionNumber === 1 ? file.creator : undefined),
        startedAt: version.createdAt,
    };
});

/** The same rule as the server: one's own upload needs CREATE, others DELETE */
const canCancel = computed(() => {
    if (pending.value === undefined || !permissions.value) return false;
    if (permissions.value.role === UserRole.ADMIN) return true;
    const rights = getEffectiveMissionRights(
        file.mission.uuid,
        file.mission.project.uuid,
        permissions.value,
    );
    if (rights >= AccessGroupRights.DELETE) return true;
    return (
        rights >= AccessGroupRights.CREATE &&
        pending.value.uploader !== undefined &&
        pending.value.uploader.uuid === user.value?.uuid
    );
});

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
