<template>
    <div class="row">
        <div class="admin-action">
            <q-btn
                label="Reset S3 tagging"
                class="button-border bg-button-primary full-width admin-action__btn"
                icon="sym_o_sell"
                flat
                @click="resetS3Tagging"
            />
            <div class="help-text q-pt-sm">
                This will delete the S3 tags for all files in the system and
                then regenerate them based on the current DB state. This action
                cannot be undone. There is no confirmation!
            </div>
        </div>
        <div class="admin-action">
            <q-btn
                label="Recompute file sizes"
                class="button-border bg-button-primary full-width admin-action__btn"
                icon="sym_o_expand"
                flat
                @click="resetFileSizes"
            />
            <div class="help-text q-pt-sm">
                This will recompute the file sizes in the database by asking S3
                for the size of each file. This action cannot be undone. There
                is no confirmation!
            </div>
        </div>

        <div class="admin-action">
            <q-btn
                label="Recalculate hashes"
                class="button-border bg-button-primary full-width admin-action__btn"
                icon="sym_o_fingerprint"
                flat
                @click="recalculateHashes"
            />
            <div class="help-text q-pt-sm">
                This will extract the MD5 hash from the file (from S3) and store
                it in the database. This action cannot be undone. There is no
                confirmation!
            </div>
        </div>

        <div class="admin-action">
            <q-btn
                label="Fix missing topics"
                class="button-border bg-button-primary full-width admin-action__btn"
                icon="sym_o_topic"
                flat
                @click="reextractTopics"
            />
            <div class="help-text q-pt-sm">
                Finds all healthy .bag files that have 0 topics and re-runs
                metadata extraction (without conversion).
            </div>
        </div>

        <div class="admin-action">
            <q-btn
                label="Backfill recording times"
                class="button-border bg-button-primary full-width admin-action__btn"
                icon="sym_o_schedule"
                flat
                @click="backfillRecordingTimes"
            />
            <div class="help-text q-pt-sm">
                Reads the first and last message time from files that do not
                know their recording window yet, so that the start date stops
                showing the upload time. Also runs hourly on its own.
            </div>
        </div>
    </div>
</template>
<script setup lang="ts">
import type {
    BackfillRecordingTimesResponseDto,
    RecalculateHashesResponseDto,
} from '@kleinkram/api-dto';
import axios from 'src/api/axios';
import { notify } from 'src/services/notify';

async function resetS3Tagging(): Promise<void> {
    await axios.post('files/resetS3Tags');

    notify.success('Resetting S3 tagging started');
}

async function resetFileSizes(): Promise<void> {
    await axios.post('files/recomputeFileSizes');

    notify.success('Recomputing file sizes started');
}

async function recalculateHashes(): Promise<void> {
    const { data } = await axios.post<RecalculateHashesResponseDto>(
        'files/maintenance/recalculate-hashes',
    );

    notify.success(
        `Recalculating hashes started. ${String(data.fileCount)} files to process`,
    );
}

async function backfillRecordingTimes(): Promise<void> {
    const { data } = await axios.post<BackfillRecordingTimesResponseDto>(
        'files/maintenance/backfill-recording-times',
    );

    notify.success(
        `Recording time backfill started. ${String(data.fileCount)} files queued.`,
    );
}

async function reextractTopics(): Promise<void> {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
    const { data } = await axios.post('files/reextractTopics');

    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/restrict-template-expressions
    notify.success(`Topic extraction started. ${data.count} files queued.`);
}
</script>

<style scoped>
/*
 * A gutter on the row rather than on the blocks themselves, so that the
 * maintenance blocks keep their spacing once there are more of them than fit
 * on a single line.
 */
.row {
    gap: 24px;
}

.admin-action {
    width: 300px;
}

/*
 * Below the desktop breakpoint the fixed-width maintenance blocks are stacked
 * and span the full width instead of overflowing the row.
 */
@media (max-width: 1023px) {
    .admin-action {
        width: 100%;
    }

    .admin-action__btn {
        min-height: 44px;
    }
}
</style>
