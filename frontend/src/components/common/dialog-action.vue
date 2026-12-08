<template>
    <q-btn
        flat
        no-caps
        :label="label"
        :class="danger ? 'bg-button-danger' : 'bg-button-primary'"
    />
</template>

<script setup lang="ts">
/**
 * The main button in the `actions` slot of base-dialog. Its label repeats
 * the verb of the dialog title ("Create project", "Delete mission"), or is
 * "Save" in a dialog that edits something.
 */
defineProps<{ label: string; danger?: boolean }>();
</script>
