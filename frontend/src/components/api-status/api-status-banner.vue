<template>
    <div
        v-if="apiStatus.kind === 'unreachable'"
        class="api-strip api-strip--error"
    >
        <q-icon name="sym_o_cloud_off" size="18px" />
        <span>Can't reach the Kleinkram server. Retrying…</span>
        <q-btn
            v-if="STATUS_PAGE_URL"
            flat
            dense
            no-caps
            label="Status"
            :href="STATUS_PAGE_URL"
            target="_blank"
            class="api-strip__action"
        />
    </div>
    <div
        v-else-if="apiStatus.kind === 'updated'"
        class="api-strip api-strip--info"
    >
        <q-icon name="sym_o_update" size="18px" />
        <span>Kleinkram was updated to {{ apiStatus.version }}.</span>
        <q-btn
            flat
            dense
            no-caps
            label="Reload"
            class="api-strip__action"
            @click="reloadPage"
        />
    </div>
</template>

<script setup lang="ts">
import {
    apiStatus,
    reloadPage,
    STATUS_PAGE_URL,
} from 'src/components/api-status/api-status';
</script>

<style scoped>
.api-strip {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 0 calc(-1 * var(--page-gutter));
    padding: 4px var(--page-gutter);
    font-size: 13px;
    border-bottom: 1px solid;
}

.api-strip--error {
    background: #fdecea;
    color: #8a1c12;
    border-color: #f5c2bd;
}

.api-strip--info {
    background: #e8f1fb;
    color: #0b3d6e;
    border-color: #bcd6f2;
}

.api-strip__action {
    margin-left: auto;
    font-weight: 600;
}
</style>
