<template>
    <q-select
        v-model="model"
        :options="options"
        :loading="isLoading"
        :option-label="optionLabel"
        option-value="uuid"
        outlined
        dense
        no-error-icon
        :hint="hint"
        :rules="[(owner) => !!owner || 'Choose an owner']"
    >
        <template #selected-item="{ opt }">
            <q-icon
                :name="ownerIcon(opt)"
                size="18px"
                class="q-mr-sm text-grey-8"
            />
            {{ optionLabel(opt) }}
        </template>
        <template #option="{ opt, itemProps, index }">
            <q-separator
                v-if="index > 0 && options[index - 1]?.kind !== opt.kind"
            />
            <q-item v-bind="itemProps" dense>
                <q-item-section avatar class="owner-option__icon">
                    <q-icon :name="ownerIcon(opt)" size="20px" />
                </q-item-section>
                <q-item-section>
                    <q-item-label>{{ optionLabel(opt) }}</q-item-label>
                    <q-item-label caption>{{
                        optionCaption(opt)
                    }}</q-item-label>
                </q-item-section>
            </q-item>
        </template>
    </q-select>
</template>

<script setup lang="ts">
/**
 * Picks the owner of an action template among the owners the signed-in user
 * may give one: their own primary group ("Only you"), the groups they are a
 * member of and the projects they have Write on.
 */
import type { TemplateOwnerOptionDto } from '@kleinkram/api-dto/types/actions/action-template.dto';
import { AccessGroupType, TemplateOwnerKind } from '@kleinkram/shared';
import { useTemplateOwnerOptions } from 'src/composables/use-actions-queries';
import {
    isPersonalOwner,
    maintainersOf,
    ownerIcon,
} from 'src/services/template-owner';
import { computed, watch } from 'vue';

const { exclude, preselectPersonal } = defineProps<{
    /** UUID of an owner to leave out, e.g. the current one */
    exclude?: string | undefined;
    /** Select "Only you" once the options have loaded */
    preselectPersonal?: boolean;
}>();
const model = defineModel<TemplateOwnerOptionDto | null>({ required: true });

const { data, isLoading } = useTemplateOwnerOptions();
const options = computed(() =>
    (data.value?.owners ?? []).filter((owner) => owner.uuid !== exclude),
);

watch(
    options,
    (owners) => {
        if (!preselectPersonal || model.value) return;
        model.value = owners.find(isPersonalOwner) ?? null;
    },
    { immediate: true },
);

const optionLabel = (owner: TemplateOwnerOptionDto | null): string => {
    if (!owner) return '';
    return isPersonalOwner(owner) ? 'Only you' : owner.name;
};

const optionCaption = (owner: TemplateOwnerOptionDto): string => {
    if (owner.kind === TemplateOwnerKind.PROJECT) return 'Project';
    switch (owner.groupType) {
        case AccessGroupType.PRIMARY: {
            return owner.name;
        }
        case AccessGroupType.AFFILIATION: {
            return 'Affiliation group';
        }
        default: {
            return 'Access group';
        }
    }
};

const hint = computed(() =>
    model.value ? maintainersOf(model.value, true) : undefined,
);
</script>

<style scoped>
.owner-option__icon {
    min-width: 32px;
}
</style>
