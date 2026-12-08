<template>
    <q-btn
        :href="documentationLink"
        round
        flat
        color="grey-8"
        target="_blank"
        icon="sym_o_help"
        aria-label="Documentation"
    >
        <q-tooltip>Documentation</q-tooltip>
    </q-btn>
</template>
<script setup lang="ts">
const { link } = defineProps<{ link?: string }>();

const documentationBasePath = 'https://kleinkram.dev';
const documentationDefaultPath = '/usage/getting-started';

const documentationLink =
    link ?? documentationBasePath + documentationDefaultPath;
</script>
