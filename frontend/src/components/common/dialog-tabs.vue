<template>
    <q-tabs
        v-model="model"
        dense
        no-caps
        align="left"
        :breakpoint="0"
        active-color="button-primary"
        indicator-color="button-primary"
        class="dialog-tabs"
    >
        <slot />
    </q-tabs>
</template>

<script setup lang="ts">
/** The tab bar in the `tabs` slot of base-dialog. */
const model = defineModel<string>({ required: true });
</script>
