<template>
    <section class="maintenance">
        <header class="maintenance__header">
            <h2 class="maintenance__title">Maintenance jobs</h2>
            <div class="maintenance__subtitle">
                Repair the database from the files in storage. Resetting storage
                tags and recomputing file sizes run until they finish, the other
                jobs in the background on the workers. Each start shows up in
                the audit log.
            </div>
        </header>
        <div
            v-for="job in JOBS"
            :key="job.job"
            class="maintenance__row row items-center no-wrap"
        >
            <q-icon :name="job.icon" size="20px" class="maintenance__icon" />
            <div class="col">
                <div class="maintenance__label">
                    {{ MAINTENANCE_JOB_LABELS[job.job] }}
                </div>
                <div class="maintenance__description">
                    {{ job.description }}
                </div>
            </div>
            <q-btn
                flat
                no-caps
                :class="
                    job.danger ? 'button-border text-negative' : 'button-border'
                "
                :label="job.danger ? 'Reset' : 'Run'"
                :loading="running === job.job"
                :disable="running !== undefined"
                @click="() => start(job)"
            />
        </div>
    </section>
</template>

<script setup lang="ts">
import { MaintenanceJob } from '@kleinkram/shared';
import { useQueryClient } from '@tanstack/vue-query';
import { MAINTENANCE_JOB_LABELS } from 'components/system/audit-log-description';
import { useQuasar } from 'quasar';
import ConfirmDialog from 'src/dialogs/confirm-dialog.vue';
import { getErrorMessage } from 'src/services/error-handling';
import { runMaintenanceJob } from 'src/services/mutations/system';
import { notify } from 'src/services/notify';
import { ref } from 'vue';

interface Job {
    job: MaintenanceJob;
    icon: string;
    description: string;
    /** Rewrites data for every file, so it is confirmed first. */
    confirm?: string;
    danger?: boolean;
}

const JOBS: Job[] = [
    {
        job: MaintenanceJob.BACKFILL_RECORDING_TIMES,
        icon: 'sym_o_schedule',
        description:
            'Reads the first and last message time of files that have no recording window yet. Also runs every hour.',
    },
    {
        job: MaintenanceJob.REEXTRACT_TOPICS,
        icon: 'sym_o_topic',
        description:
            'Reads the topics again for healthy .bag files that have none. Does not convert the files.',
    },
    {
        job: MaintenanceJob.RECOMPUTE_FILE_SIZES,
        icon: 'sym_o_expand',
        description:
            'Asks storage for the size of every file and writes it to the database.',
        confirm:
            'Every file size in the database is replaced by the size in storage.',
    },
    {
        job: MaintenanceJob.RECALCULATE_HASHES,
        icon: 'sym_o_fingerprint',
        description:
            'Reads healthy files that have no MD5 hash from storage and stores their hash. Existing hashes are kept.',
        confirm:
            'Every healthy file without a hash is read from storage once. With many such files this takes hours.',
    },
    {
        job: MaintenanceJob.RESET_STORAGE_TAGS,
        icon: 'sym_o_sell',
        description:
            'Deletes the storage tags of all files and writes them again from the database.',
        confirm:
            'The tags of every file are deleted and written again. This cannot be undone.',
        danger: true,
    },
];

const $q = useQuasar();
const queryClient = useQueryClient();
const running = ref<MaintenanceJob>();

async function run(job: MaintenanceJob): Promise<string> {
    running.value = job;
    try {
        return await runMaintenanceJob(job);
    } finally {
        running.value = undefined;
        void queryClient.invalidateQueries({ queryKey: ['systemAuditLog'] });
    }
}

function start(job: Job): void {
    if (job.confirm === undefined) {
        run(job.job)
            .then((message) => {
                notify.success(message);
            })
            .catch((error: unknown) => {
                notify.error(
                    `Could not start the job: ${getErrorMessage(error)}`,
                    { error },
                );
            });
        return;
    }

    let message = '';
    $q.dialog({
        component: ConfirmDialog,
        componentProps: {
            title: MAINTENANCE_JOB_LABELS[job.job],
            message: job.confirm,
            okLabel: job.danger ? 'Reset tags' : 'Start job',
            danger: job.danger,
            // the dialog starts the job and shows a failure itself
            action: async () => {
                message = await run(job.job);
            },
        },
    }).onOk(() => {
        notify.success(message);
    });
}
</script>

<style scoped>
.maintenance {
    background: white;
    border: 1px solid #e0e0e0;
}

.maintenance__header {
    padding: 16px;
}

.maintenance__title {
    margin: 0;
    font-size: 1rem;
    font-weight: 600;
    line-height: 1.5rem;
}

.maintenance__subtitle,
.maintenance__description {
    font-size: 0.8125rem;
    color: #6f6f6f;
}

.maintenance__row {
    gap: 16px;
    padding: 12px 16px;
    border-top: 1px solid #e0e0e0;
}

.maintenance__icon {
    color: #525252;
    align-self: flex-start;
    margin-top: 2px;
}

.maintenance__label {
    font-size: 0.875rem;
    font-weight: 500;
}

@media (max-width: 599px) {
    .maintenance__row {
        flex-wrap: wrap;
    }

    .maintenance__row .q-btn {
        width: 100%;
        min-height: 44px;
    }
}
</style>
