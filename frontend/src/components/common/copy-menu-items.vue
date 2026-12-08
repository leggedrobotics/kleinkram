<template>
    <q-separator />
    <menu-item icon="sym_o_content_copy" label="Copy name" @click="copyName" />
    <menu-item icon="sym_o_fingerprint" label="Copy UUID" @click="copyUuid" />
    <q-separator />
</template>

<script setup lang="ts">
import MenuItem from 'components/common/menu-item.vue';
import { copyToClipboard } from 'quasar';
import { notify } from 'src/services/notify';

const properties = defineProps<{ name: string; uuid: string }>();

async function copy(value: string): Promise<void> {
    try {
        await copyToClipboard(value);
        notify.success('Copied');
    } catch {
        notify.error('Copy failed');
    }
}

const copyName = (): Promise<void> => copy(properties.name);
const copyUuid = (): Promise<void> => copy(properties.uuid);
</script>
