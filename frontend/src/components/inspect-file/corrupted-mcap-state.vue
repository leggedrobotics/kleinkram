<template>
    <section class="corrupted-mcap" aria-label="Why this file cannot be read">
        <!-- the same strip as the facts of a readable MCAP, with failed checks -->
        <div v-if="checks" class="corrupted-mcap__checks row">
            <div
                v-for="check in checks"
                :key="check.label"
                class="corrupted-mcap__check col-12 col-sm-6 col-md"
            >
                <div class="corrupted-mcap__label">{{ check.label }}</div>
                <div
                    class="corrupted-mcap__value"
                    :class="`corrupted-mcap__value--${check.status}`"
                >
                    {{ check.value }}
                </div>
                <div class="corrupted-mcap__detail">{{ check.detail }}</div>
            </div>
        </div>

        <div class="corrupted-mcap__body">
            <div class="corrupted-mcap__error">
                <div class="row items-center justify-between q-mb-xs">
                    <span class="corrupted-mcap__label">Reported error</span>
                    <button
                        type="button"
                        class="corrupted-mcap__link"
                        @click="copyError"
                    >
                        Copy
                    </button>
                </div>
                <pre class="corrupted-mcap__pre">{{
                    file.stateComment || 'No error was recorded.'
                }}</pre>
            </div>

            <div class="corrupted-mcap__recovery">
                <h3 class="corrupted-mcap__title">Recover readable messages</h3>
                <p class="corrupted-mcap__text">
                    Runs <code>mcap recover</code> and saves the messages it can
                    read as a new version of this file. This version stays in
                    the version history.
                </p>
                <div class="row items-center q-gutter-sm">
                    <!-- stays available after a run: a failed recovery is when you retry -->
                    <q-btn
                        unelevated
                        no-caps
                        class="bg-button-secondary text-on-color"
                        :label="
                            hasRecoveryAction
                                ? 'Recover again'
                                : 'Try to recover'
                        "
                        :loading="recovering"
                        @click="recoverFile"
                    />
                    <q-btn
                        v-if="hasRecoveryAction"
                        flat
                        dense
                        no-caps
                        color="primary"
                        icon-right="sym_o_open_in_new"
                        label="View recovery run"
                        :to="actionLink"
                    />
                </div>
            </div>
        </div>
    </section>
</template>

<script setup lang="ts">
import type { FileDto } from '@kleinkram/api-dto/types/file/file.dto';
import { FileEventType } from '@kleinkram/shared';
import { copyToClipboard, useQuasar } from 'quasar';
import { diagnoseMcapError } from 'src/services/mcap-diagnosis';
import { recoverMcapFile } from 'src/services/mutations/file';
import { getFileEvents } from 'src/services/queries/file';
import { computed, onMounted, ref } from 'vue';

const properties = defineProps<{ file: FileDto }>();

const $q = useQuasar();
const recovering = ref(false);
const recoveryActionUuid = ref<string | undefined>(undefined);

const checks = computed(() => diagnoseMcapError(properties.file.stateComment));

const hasRecoveryAction = computed(
    () => recoveryActionUuid.value !== undefined,
);

const actionLink = computed(() => ({
    name: 'AnalysisDetailsPage',
    params: { id: recoveryActionUuid.value },
}));

onMounted(async () => {
    try {
        const events = await getFileEvents(properties.file.uuid);
        const recoveryEvent = events.data.find(
            (fileEvent) =>
                fileEvent.type === FileEventType.RECOVERY_TRIGGERED &&
                fileEvent.action !== undefined,
        );
        recoveryActionUuid.value = recoveryEvent?.action?.uuid;
    } catch {
        // A missing history only costs the link to the running recovery.
    }
});

const copyError = async (): Promise<void> => {
    try {
        await copyToClipboard(properties.file.stateComment ?? '');
        $q.notify({ message: 'Copied', color: 'positive', timeout: 1000 });
    } catch {
        $q.notify({ message: 'Copy failed', color: 'negative' });
    }
};

const recoverFile = async (): Promise<void> => {
    recovering.value = true;
    try {
        const result = await recoverMcapFile(properties.file.uuid);
        recoveryActionUuid.value = result.actionUUID;
        $q.notify({
            message: 'Recovery started for this file',
            color: 'positive',
            position: 'bottom',
            timeout: 3000,
        });
    } catch (error_: unknown) {
        const error = error_ as { response?: { data?: { message?: string } } };
        $q.notify({
            message:
                error.response?.data?.message ?? 'Could not start recovery',
            color: 'negative',
            icon: 'sym_o_warning',
            position: 'bottom',
            timeout: 3000,
        });
    } finally {
        recovering.value = false;
    }
};
</script>

<style scoped>
.corrupted-mcap__checks {
    border: 1px solid #e0e0e0;
    border-radius: 4px;
    background-color: #fff;
}

.corrupted-mcap__check {
    min-width: 0;
    padding: 12px 16px;
    border-right: 1px solid #e0e0e0;
}

.corrupted-mcap__check:last-child {
    border-right: 0;
}

.corrupted-mcap__label {
    color: #666;
    font-size: 12px;
}

.corrupted-mcap__value {
    font-size: 14.5px;
    font-weight: 500;
}

.corrupted-mcap__value--failed {
    color: #da1e28;
}

.corrupted-mcap__value--unchecked {
    color: #8d8d8d;
    font-weight: 400;
}

.corrupted-mcap__detail {
    color: #6f6f6f;
    font-size: 12px;
}

.corrupted-mcap__body {
    display: grid;
    grid-template-columns: minmax(0, 3fr) minmax(0, 2fr);
    gap: 24px;
    align-items: start;
    margin-top: 24px;
}

.corrupted-mcap__pre {
    margin: 0;
    padding: 12px 14px;
    border: 1px solid #e0e0e0;
    border-radius: 4px;
    background-color: #fff;
    color: #161616;
    font-family: monospace;
    font-size: 12px;
    line-height: 1.6;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
}

.corrupted-mcap__link {
    padding: 0;
    border: 0;
    background: none;
    color: #525252;
    font: inherit;
    font-size: 12px;
    text-decoration: underline;
    text-underline-offset: 2px;
    cursor: pointer;
}

.corrupted-mcap__recovery {
    padding: 16px 20px;
    border: 1px solid #e0e0e0;
    border-radius: 4px;
    background-color: #fff;
}

.corrupted-mcap__title {
    margin: 0 0 4px;
    font-size: 1rem;
    font-weight: 600;
    line-height: 1.5rem;
}

.corrupted-mcap__text {
    margin: 0 0 12px;
    color: #393939;
}

.corrupted-mcap__text code {
    font-size: 0.95em;
}

@media (max-width: 1023px) {
    .corrupted-mcap__check {
        border-right: 0;
        border-bottom: 1px solid #e0e0e0;
    }

    .corrupted-mcap__check:last-child {
        border-bottom: 0;
    }

    .corrupted-mcap__body {
        grid-template-columns: minmax(0, 1fr);
    }
}
</style>
