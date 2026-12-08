<template>
    <button
        type="button"
        class="copy-value"
        :aria-label="`Copy ${label}`"
        @click="copy"
    >
        <span class="copy-value__text">{{ value }}</span>
        <q-icon
            :name="copied ? 'sym_o_check' : 'sym_o_content_copy'"
            size="16px"
            class="copy-value__icon"
        />
        <q-tooltip :delay="400">
            {{ copied ? 'Copied' : `Copy ${label}` }}
        </q-tooltip>
    </button>
</template>

<script setup lang="ts">
/**
 * A value people paste elsewhere, such as a UUID: the whole text copies it
 * on click, and the icon confirms the copy in place.
 */
import { copyToClipboard } from 'quasar';
import { notify } from 'src/services/notify';
import { ref } from 'vue';

const { value, label = 'UUID' } = defineProps<{
    value: string;
    /** what is copied, for the tooltip, e.g. "UUID" or "project UUID" */
    label?: string;
}>();

const copied = ref(false);
let resetTimer: ReturnType<typeof setTimeout> | undefined;

async function copy(): Promise<void> {
    try {
        await copyToClipboard(value);
    } catch {
        notify.error('Copy failed');
        return;
    }
    copied.value = true;
    clearTimeout(resetTimer);
    resetTimer = setTimeout(() => {
        copied.value = false;
    }, 1500);
}
</script>

<style scoped>
.copy-value {
    display: inline-flex;
    gap: 8px;
    align-items: center;
    max-width: 100%;
    margin: -2px -6px;
    padding: 2px 6px;
    color: inherit;
    font: inherit;
    font-family: monospace;
    text-align: left;
    background: none;
    border: 0;
    border-radius: 4px;
    cursor: pointer;
}

.copy-value:hover {
    background: #e8e8e8;
}

.copy-value:focus-visible {
    outline: 2px solid #0f62fe;
    outline-offset: 0;
}

.copy-value__text {
    min-width: 0;
    overflow-wrap: anywhere;
}

.copy-value__icon {
    flex: none;
    color: #6f6f6f;
}

.copy-value:hover .copy-value__icon {
    color: #161616;
}
</style>
