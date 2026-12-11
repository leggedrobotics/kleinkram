<template>
    <q-btn
        flat
        round
        dense
        size="sm"
        color="grey-8"
        :icon="active ? 'sym_o_fullscreen_exit' : 'sym_o_fullscreen'"
        :aria-label="label"
        @click="toggle"
    >
        <q-tooltip>{{ label }}</q-tooltip>
    </q-btn>
</template>

<script setup lang="ts">
import { computed } from 'vue';

const { active } = defineProps<{ active: boolean }>();
const emit = defineEmits<{ toggle: [] }>();

const label = computed(() => (active ? 'Exit fullscreen' : 'Fullscreen'));
const toggle = (): void => {
    emit('toggle');
};
</script>
