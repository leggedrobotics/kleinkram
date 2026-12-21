<template>
    <button
        type="button"
        class="request-id-chip"
        aria-label="Copy request ID"
        @click="copy"
    >
        <span>{{ shortRequestId(requestId) }}</span>
        <q-icon name="sym_o_content_copy" size="13px" />
        <q-tooltip :delay="400">Copy request ID</q-tooltip>
    </button>
</template>

<script setup lang="ts">
/**
 * The request ID of a failed API request, for the user to quote when
 * reporting the problem: the first characters on a gray chip, a click copies
 * the full ID.
 */
import { copyRequestId } from 'src/services/notify';
import { shortRequestId } from 'src/services/request-id';

const { requestId } = defineProps<{ requestId: string }>();

function copy(): void {
    copyRequestId(requestId);
}
</script>

<style scoped>
/* $text-secondary on the gray of a hovered row */
.request-id-chip {
    display: inline-flex;
    flex: none;
    gap: 4px;
    align-items: center;
    padding: 1px 4px 1px 6px;
    border: 0;
    border-radius: 3px;
    background: #e8e8e8;
    color: #525252;
    font-family: monospace;
    font-size: 11px;
    line-height: 16px;
    vertical-align: middle;
    cursor: pointer;
}

.request-id-chip:hover {
    background: #dcdcdc;
}

.request-id-chip:focus-visible {
    outline: 2px solid #0f62fe;
    outline-offset: 0;
}

.request-id-chip .q-icon {
    color: #6f6f6f;
}
</style>
