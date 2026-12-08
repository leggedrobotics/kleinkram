<template>
    <div class="no-metadata-fields">
        <q-icon
            name="sym_o_sell"
            size="28px"
            class="no-metadata-fields__icon"
        />
        <div class="no-metadata-fields__title">
            This project has no metadata fields
        </div>
        <p class="no-metadata-fields__text">
            Fields are defined per project; each mission then gets a value for
            every field.
        </p>
        <ConfigureMetadataTypesDialogOpener
            v-if="canModifyFields"
            :project-uuid="projectUuid"
        >
            <q-btn
                unelevated
                no-caps
                class="bg-button-primary text-on-color"
                icon="sym_o_add"
                label="Add metadata fields"
                @click="onConfigure"
            />
        </ConfigureMetadataTypesDialogOpener>
        <p v-else class="no-metadata-fields__text">
            Ask someone with Write access to the project to add them.
        </p>
    </div>
</template>

<script setup lang="ts">
import ConfigureMetadataTypesDialogOpener from 'components/button-wrapper/dialog-opener-configure-metadata-types.vue';
import { canModifyProject, usePermissionsQuery } from 'src/hooks/query-hooks';
import { computed } from 'vue';

const { projectUuid } = defineProps<{ projectUuid: string }>();
const emit = defineEmits<{ configure: [] }>();
const onConfigure = (): void => {
    emit('configure');
};

const { data: permissions } = usePermissionsQuery();
const canModifyFields = computed(() =>
    canModifyProject(projectUuid, permissions.value),
);
</script>

<style scoped>
.no-metadata-fields {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    padding: 32px 24px;
}

.no-metadata-fields .q-btn {
    margin-top: 8px;
    text-align: center;
}

.no-metadata-fields__icon {
    color: #8d8d8d;
}

.no-metadata-fields__title {
    font-weight: 600;
}

.no-metadata-fields__text {
    max-width: 360px;
    margin: 0;
    color: #525252;
}
</style>
