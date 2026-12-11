<!--
    A round icon button of the header's right side. It centers itself in the
    header row: the row is a stretching flex container, which would otherwise
    pull a lone button to its full height and turn the round hover shade into
    an oval.
-->
<template>
    <q-btn
        round
        flat
        color="grey-8"
        class="self-center"
        :icon="icon"
        :aria-label="label"
        v-bind="href === undefined ? {} : { href, target: '_blank' }"
    >
        <q-tooltip>{{ tooltip ?? label }}</q-tooltip>
        <slot />
    </q-btn>
</template>

<script setup lang="ts">
defineProps<{
    icon: string;
    /** Accessible name; also the tooltip unless `tooltip` is set. */
    label: string;
    tooltip?: string;
    /** Opens this address in a new tab. */
    href?: string;
}>();
</script>
