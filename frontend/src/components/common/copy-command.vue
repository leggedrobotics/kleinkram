<template>
    <div
        class="copy-command"
        :class="{
            'copy-command--wrap': wrap,
            'copy-command--inverse': inverse,
        }"
    >
        <code
            ref="text"
            class="copy-command__text"
            :class="{ 'fade-start': fade.start, 'fade-end': fade.end }"
            :tabindex="fade.start || fade.end ? 0 : undefined"
            @scroll="updateFade"
            >{{ command }}</code
        >
        <q-btn
            flat
            dense
            round
            size="sm"
            class="copy-command__button"
            :class="{ 'copy-command__button--copied': copied }"
            :aria-label="`Copy ${label}`"
            @click.stop="copy"
        >
            <transition name="copy-command-pop" mode="out-in">
                <q-icon
                    :key="copied ? 'check' : 'copy'"
                    :name="copied ? 'sym_o_check' : 'sym_o_content_copy'"
                    size="18px"
                />
            </transition>
            <q-tooltip :delay="300">{{ copied ? 'Copied' : 'Copy' }}</q-tooltip>
        </q-btn>
        <span class="copy-command__status" aria-live="polite">{{
            copied ? 'Copied' : ''
        }}</span>
    </div>
</template>

<script setup lang="ts">
/**
 * A command, key or other text people paste into a terminal: shown in a
 * monospace box with a button that copies it and confirms the copy in place.
 * Long text stays on one line and scrolls, with a fade at the cut-off edge,
 * unless `wrap` is set.
 */
import { copyToClipboard } from 'quasar';
import { notify } from 'src/services/notify';
import { onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';

const {
    command,
    label = 'command',
    wrap,
    inverse,
} = defineProps<{
    command: string;
    /** What is copied, for the button's label, e.g. "API key". */
    label?: string;
    /** Break long text over several lines instead of scrolling it. */
    wrap?: boolean;
    /** For dark backgrounds, such as the table selection bar. */
    inverse?: boolean;
}>();

const emit = defineEmits<{ copied: [] }>();

const COPIED_MS = 1500;

const copied = ref(false);
let resetTimer: ReturnType<typeof setTimeout> | undefined;

async function copy(): Promise<void> {
    try {
        await copyToClipboard(command);
    } catch {
        notify.error('Copy failed');
        return;
    }
    copied.value = true;
    emit('copied');
    clearTimeout(resetTimer);
    resetTimer = setTimeout(() => {
        copied.value = false;
    }, COPIED_MS);
}

const text = ref<HTMLElement | null>(null);
const fade = reactive({ start: false, end: false });

function updateFade(): void {
    const element = text.value;
    if (!element || wrap) {
        fade.start = false;
        fade.end = false;
        return;
    }
    const hidden = element.scrollWidth - element.clientWidth;
    fade.start = hidden > 1 && element.scrollLeft > 1;
    fade.end = hidden > 1 && element.scrollLeft < hidden - 1;
}

const resizeObserver = new ResizeObserver(updateFade);
onMounted(() => {
    if (text.value) resizeObserver.observe(text.value);
    updateFade();
});
watch(
    () => command,
    () => {
        updateFade();
    },
    { flush: 'post' },
);
onBeforeUnmount(() => {
    resizeObserver.disconnect();
    clearTimeout(resetTimer);
});
</script>

<style scoped>
/* Same tokens as BaseDialog: $text-primary #161616, $layer #f4f4f4,
   $support-success #24a148, $focus #0f62fe */
.copy-command {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    min-height: 36px;
    padding: 0 4px 0 12px;
    border-radius: 4px;
    background: #f4f4f4;
    color: #161616;
}

.copy-command__text {
    flex: 1 1 auto;
    min-width: 0;
    overflow-x: auto;
    font-family: 'Roboto Mono', monospace;
    font-size: 13px;
    line-height: 20px;
    white-space: nowrap;
    background: none;
    scrollbar-width: none;
    --fade-start: 0px;
    --fade-end: 0px;
    mask-image: linear-gradient(
        to right,
        transparent,
        #000 var(--fade-start),
        #000 calc(100% - var(--fade-end)),
        transparent
    );
}

.copy-command__text::-webkit-scrollbar {
    display: none;
}

.copy-command__text.fade-start {
    --fade-start: 24px;
}

.copy-command__text.fade-end {
    --fade-end: 24px;
}

/* the mask would clip an outline on the text itself, so ring the box */
.copy-command__text:focus-visible {
    outline: none;
}

.copy-command:has(.copy-command__text:focus-visible) {
    outline: 2px solid #0f62fe;
    outline-offset: 2px;
}

.copy-command--wrap {
    align-items: flex-start;
    padding-top: 8px;
    padding-bottom: 8px;
}

.copy-command--wrap .copy-command__text {
    overflow-x: visible;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
}

.copy-command--wrap .copy-command__button {
    margin-top: -4px;
}

.copy-command__button {
    flex: none;
    color: #525252;
}

.copy-command__button--copied {
    color: #24a148;
}

.copy-command--inverse {
    background: rgb(255 255 255 / 16%);
    color: #fff;
}

.copy-command--inverse .copy-command__button {
    color: #fff;
}

.copy-command--inverse .copy-command__button--copied {
    background: rgb(255 255 255 / 24%);
}

.copy-command__status {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
}

.copy-command-pop-enter-active {
    transition:
        transform 160ms cubic-bezier(0.2, 0, 0.38, 0.9),
        opacity 160ms;
}

.copy-command-pop-leave-active {
    transition: opacity 80ms;
}

.copy-command-pop-enter-from {
    transform: scale(0.4);
    opacity: 0;
}

.copy-command-pop-leave-to {
    opacity: 0;
}

@media (prefers-reduced-motion: reduce) {
    .copy-command-pop-enter-active,
    .copy-command-pop-leave-active {
        transition: none;
    }
}
</style>
