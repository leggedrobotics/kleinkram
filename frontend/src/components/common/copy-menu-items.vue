<template>
    <q-separator />
    <menu-item icon="sym_o_content_copy" label="Copy name" @click="copyName" />
    <menu-item icon="sym_o_fingerprint" label="Copy UUID" @click="copyUuid" />
    <q-separator />
</template>

<script setup lang="ts">
import MenuItem from 'components/common/menu-item.vue';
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
