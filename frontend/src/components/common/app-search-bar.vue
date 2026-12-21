<template>
    <q-input
        ref="inputReference"
        v-model="model"
        type="search"
        :debounce="debounce"
        :placeholder="placeholder"
        dense
        outlined
        hide-bottom-space
        :bg-color="panel ? 'white' : undefined"
        class="app-search-bar"
        :class="{ 'app-search-bar--panel': panel }"
    >
        <template v-if="panel" #prepend>
            <q-icon name="sym_o_search" class="q-ml-xs" />
        </template>
        <template #append>
            <slot name="append-start" />
            <q-icon
                v-if="model"
                :name="panel ? 'sym_o_close' : 'sym_o_cancel'"
                class="cursor-pointer"
                aria-label="Clear search"
                @click="clear"
            />
            <q-icon v-else-if="!panel" name="sym_o_search" />
            <slot name="append-end" />
        </template>
    </q-input>
</template>

<script setup lang="ts">
import { QInput } from 'quasar';
import { ref } from 'vue';

const model = defineModel<string | null | undefined>();

withDefaults(
    defineProps<{
        placeholder?: string;
        debounce?: string | number;
        /** Full-width look of the search field in a `search-panel`. */
        panel?: boolean;
    }>(),
    {
        placeholder: 'Search...',
        debounce: 300,
        panel: false,
    },
);

const clear = (): void => {
    model.value = '';
};

const inputReference = ref<QInput | null>(null);

const focus = (): void => {
    inputReference.value?.focus();
};

defineExpose({
    focus,
});
</script>

<style scoped>
.app-search-bar:not(.app-search-bar--panel) :deep(.q-field__control),
.app-search-bar:not(.app-search-bar--panel) :deep(.q-field__marginal) {
    height: 36px;
    min-height: 36px;
}

/* Touch target on small screens */
@media (max-width: 1023px) {
    :deep(.q-field__control),
    :deep(.q-field__marginal) {
        height: 40px;
        min-height: 40px;
    }
}
</style>
