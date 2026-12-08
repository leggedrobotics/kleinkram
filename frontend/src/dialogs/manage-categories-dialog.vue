<template>
    <base-dialog ref="dialogRef" size="lg" fixed-height cancel-label="Close">
        <template #title>Manage categories</template>
        <template #content>
            <CategoryManager :project-uuid="projectUuid" />
        </template>
    </base-dialog>
</template>

<script setup lang="ts">
import CategoryManager from 'components/category-manager.vue';
import { useDialogPluginComponent } from 'quasar';
import BaseDialog from 'src/dialogs/base-dialog.vue';

defineProps<{ projectUuid: string }>();
defineEmits([...useDialogPluginComponent.emits]);

const { dialogRef } = useDialogPluginComponent();
</script>
