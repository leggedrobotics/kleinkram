<template>
    <div class="cursor-pointer" style="height: 100%" @click="open">
        <slot />
    </div>
</template>

<script setup lang="ts">
import { useQueryClient } from '@tanstack/vue-query';
import { useQuasar } from 'quasar';
import CreateApiKeyDialog from 'src/dialogs/create-api-key-dialog.vue';
import type { ApiKeyScopeTarget } from 'src/services/api-key-scope';

const { scopeTo } = defineProps<{ scopeTo: ApiKeyScopeTarget }>();

const $q = useQuasar();
const queryClient = useQueryClient();

const open = (): void => {
    $q.dialog({
        component: CreateApiKeyDialog,
        componentProps: { scopeTo },
    }).onDismiss(() => {
        void queryClient.invalidateQueries({ queryKey: ['personal-api-keys'] });
    });
};
</script>
