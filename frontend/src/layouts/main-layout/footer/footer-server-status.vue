<template>
    <span v-if="!apiReachable" class="server-status server-status--down">
        <span class="server-status__dot" />
        Server unreachable
    </span>
    <span v-else-if="kleinkramVersion" class="server-status">
        <span class="server-status__dot" />
        Server {{ kleinkramVersion }}
    </span>
</template>

<script setup lang="ts">
import { apiReachable, kleinkramVersion } from 'src/api/axios';
</script>

<style scoped>
.server-status {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    white-space: nowrap;
}

.server-status__dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: currentColor;
}

.server-status--down {
    color: #b3261e;
}
</style>
