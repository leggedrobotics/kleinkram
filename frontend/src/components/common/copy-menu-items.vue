<template>
    <q-item v-ripple clickable @click="copyName">
        <q-item-section>Copy name</q-item-section>
    </q-item>
    <q-item v-ripple clickable @click="copyUuid">
        <q-item-section>Copy UUID</q-item-section>
    </q-item>
    <q-separator />
</template>

<script setup lang="ts">
import { copyToClipboard, Notify } from 'quasar';

const properties = defineProps<{ name: string; uuid: string }>();

async function copy(value: string): Promise<void> {
    try {
        await copyToClipboard(value);
        Notify.create({ message: 'Copied', color: 'positive', timeout: 1000 });
    } catch {
        Notify.create({ message: 'Copy failed', color: 'negative' });
    }
}

const copyName = (): Promise<void> => copy(properties.name);
const copyUuid = (): Promise<void> => copy(properties.uuid);
</script>
