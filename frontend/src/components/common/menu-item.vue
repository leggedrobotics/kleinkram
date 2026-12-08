<template>
    <q-item v-ripple clickable :class="{ 'text-negative': negative }">
        <q-item-section avatar>
            <q-icon :name="icon" />
        </q-item-section>
        <q-item-section>{{ label }}</q-item-section>
    </q-item>
</template>

<script setup lang="ts">
defineProps<{ icon: string; label: string; negative?: boolean }>();
</script>
