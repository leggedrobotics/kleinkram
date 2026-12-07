<template>
    <span v-if="STATUS_PAGE_URL">
        <a
            class="text-placeholder"
            style="text-decoration: none"
            :href="STATUS_PAGE_URL"
        >
            Statuspage</a
        >
    </span>
</template>

<script setup lang="ts">
import { STATUS_PAGE_URL } from 'src/components/api-status/api-status';
</script>
