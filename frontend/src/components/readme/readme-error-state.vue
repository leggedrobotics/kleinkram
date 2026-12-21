<template>
    <div
        class="text-center q-pa-xl bg-grey-1 rounded-borders text-grey-7 readme-error-state"
    >
        <q-icon name="sym_o_description" size="3em" class="q-mb-sm" />
        <div class="text-h6">Couldn't load the README</div>
        <div v-if="reason" class="text-caption q-mt-xs">{{ reason }}</div>
        <q-btn
            v-if="retry"
            flat
            dense
            no-caps
            icon="sym_o_refresh"
            label="Try again"
            class="button-border q-px-sm q-mt-md bg-white text-grey-9"
            :loading="isRetrying"
            @click="retry"
        />
        <div
            v-if="details || requestId"
            class="q-mt-md readme-error-state__details"
        >
            {{ details }}
            <template v-if="requestId">
                <template v-if="details">·</template>
                <request-id-chip :request-id="requestId" />
            </template>
        </div>
    </div>
</template>

<script setup lang="ts">
import { isAxiosError } from 'axios';
import RequestIdChip from 'src/components/common/request-id-chip.vue';
import {
    getErrorMessage,
    getErrorStatus,
    getRequestId,
} from 'src/services/error-handling';
import { computed } from 'vue';

const properties = defineProps<{
    /** What the request failed with, for the reason and the details line. */
    error: unknown;
    isRetrying?: boolean;
    retry?: () => Promise<void>;
}>();

const isNetworkError = computed(
    () => isAxiosError(properties.error) && !properties.error.response,
);

const reason = computed((): string => {
    if (isNetworkError.value) return 'Check your connection.';
    const status = getErrorStatus(properties.error) ?? 0;
    return status >= 500 ? 'Something went wrong on our side.' : '';
});

const requestId = computed(() => getRequestId(properties.error));

/** The status and the server's message, for whoever reports the bug. */
const details = computed((): string => {
    if (!isAxiosError(properties.error)) return '';
    const status = getErrorStatus(properties.error);
    const message = getErrorMessage(properties.error, '');
    return [status, message].filter(Boolean).join(' · ');
});
</script>

<style scoped>
.readme-error-state {
    border: 2px dashed #e0e0e0;
}

.readme-error-state__details {
    font-family: monospace;
    font-size: 11px;
    color: #9e9e9e;
    word-break: break-word;
}

@media (max-width: 599px) {
    .readme-error-state {
        padding: 32px 16px;
    }
}
</style>
