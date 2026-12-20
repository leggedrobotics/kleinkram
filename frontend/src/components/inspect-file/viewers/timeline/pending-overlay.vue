<template>
    <transition name="pending-overlay">
        <div v-if="show" class="pending-overlay" aria-live="polite">
            <div v-if="failed" class="pending-overlay__chip text-caption">
                <q-icon
                    name="sym_o_error"
                    size="16px"
                    color="negative"
                    class="q-mr-sm"
                />
                Could not load this {{ unit.toLowerCase() }}
            </div>
            <div v-else class="pending-overlay__chip text-caption">
                <q-spinner size="14px" color="grey-8" class="q-mr-sm" />
                Loading {{ unit.toLowerCase() }}
            </div>
        </div>
    </transition>
</template>

<script setup lang="ts">
/**
 * Covers a preview's content while the message the user scrubbed to loads;
 * the previous message stays visible, faded, underneath.
 */
withDefaults(
    defineProps<{
        show: boolean;
        /** The load ended without the message. */
        failed?: boolean;
        unit?: string;
    }>(),
    { failed: false, unit: 'Message' },
);
</script>

<style scoped>
.pending-overlay {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    background: rgba(255, 255, 255, 0.55);
    pointer-events: none;
    z-index: 1;
}

.pending-overlay__chip {
    display: flex;
    align-items: center;
    padding: 4px 12px;
    border-radius: 999px;
    background: #fff;
    color: #424242;
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.15);
}

/* Only a load that takes a moment shows: a cached neighbor does not flash. */
.pending-overlay-enter-active {
    transition: opacity 0.15s ease 0.15s;
}

.pending-overlay-leave-active {
    transition: opacity 0.1s ease;
}

.pending-overlay-enter-from,
.pending-overlay-leave-to {
    opacity: 0;
}
</style>
