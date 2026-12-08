<template>
    <div class="setting-toggle">
        <div class="setting-toggle__text">
            <div class="setting-toggle__label">{{ label }}</div>
            <div v-if="$slots.default" class="setting-toggle__description">
                <slot />
            </div>
        </div>
        <q-toggle
            v-model="model"
            :name="name"
            :aria-label="label"
            :disable="disable"
            color="button-primary"
            dense
        />
    </div>
</template>

<script setup lang="ts">
defineProps<{ label: string; name: string; disable?: boolean }>();
const model = defineModel<boolean>({ required: true });
</script>

<style scoped>
.setting-toggle {
    display: flex;
    align-items: flex-start;
    gap: 16px;
    padding: 12px 0;
}

.setting-toggle + .setting-toggle {
    border-top: 1px solid #e0e0e0;
}

.setting-toggle__text {
    flex: 1;
    min-width: 0;
}

.setting-toggle__label {
    display: block;
    font-size: 0.875rem;
    font-weight: 500;
    line-height: 1.25rem;
    color: inherit;
}

.setting-toggle__description {
    font-size: 0.8125rem;
    line-height: 1.125rem;
    color: #6f6f6f;
    margin-top: 2px;
}
</style>
