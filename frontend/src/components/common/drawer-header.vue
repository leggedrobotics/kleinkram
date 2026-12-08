<template>
    <div
        class="q-pa-lg flex row no-wrap justify-between items-center drawer-header"
    >
        <div class="flex column justify-center drawer-header__text">
            <h2 class="q-ma-none drawer-header__title">{{ title }}</h2>
            <span v-if="subtitle" class="drawer-header__subtitle">
                {{ subtitle }}
            </span>
            <span v-if="$slots.caption" class="drawer-header__caption">
                <slot name="caption" />
            </span>
        </div>
        <div v-if="$slots.actions" class="drawer-header__actions">
            <slot name="actions" />
        </div>
        <q-btn
            flat
            round
            dense
            icon="sym_o_close"
            aria-label="Close"
            class="drawer-header__close"
            @click="emitClose"
        />
    </div>
</template>

<script setup lang="ts">
defineProps<{
    title: string;
    subtitle?: string;
}>();

const emit = defineEmits(['close']);

const emitClose = (): void => {
    emit('close');
};
</script>

<style scoped>
.drawer-header {
    min-height: 72px;
    gap: 12px;
}

.drawer-header__text {
    min-width: 0;
    overflow-wrap: anywhere;
}

/* the title style of base-dialog */
.drawer-header__title {
    color: #161616;
    font-size: 1.25rem;
    font-weight: 600;
    line-height: 1.75rem;
    letter-spacing: 0;
}

.drawer-header__subtitle {
    margin-top: 2px;
    color: #525252;
    font-family: monospace;
    font-size: 12px;
    line-height: 1rem;
}

.drawer-header__caption {
    margin-top: 2px;
    color: #525252;
    font-size: 0.875rem;
}

.drawer-header__actions {
    display: flex;
    flex: none;
    gap: 8px;
    align-items: center;
    margin-left: auto;
}

.drawer-header__close {
    flex: none;
    color: #161616;
}

@media (max-width: 599px) {
    .drawer-header {
        padding: 16px;
    }
}
</style>
