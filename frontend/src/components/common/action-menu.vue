<template>
    <q-menu
        auto-close
        anchor="bottom right"
        self="top right"
        class="action-menu"
    >
        <q-list>
            <slot />
        </q-list>
    </q-menu>
</template>

<script setup lang="ts">
/**
 * The menu behind a ⋮ or "more" button. Fill it with `menu-item`s, grouped
 * by `q-separator`s, with a destructive item (`negative`) last.
 */
</script>

<style>
.action-menu {
    min-width: 220px;
    max-width: 320px;
}
</style>
