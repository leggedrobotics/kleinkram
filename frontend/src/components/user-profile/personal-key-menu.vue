<template>
    <q-btn flat dense round icon="sym_o_more_vert" aria-label="Key actions">
        <action-menu>
            <menu-item
                icon="sym_o_history"
                label="Activity"
                @click="onActivity"
            />
            <menu-item
                v-if="apiKey.status === PersonalApiKeyStatus.ACTIVE"
                icon="sym_o_edit"
                label="Rename"
                @click="onRename"
            />
            <menu-item
                v-if="apiKey.status !== PersonalApiKeyStatus.REVOKED"
                icon="sym_o_autorenew"
                label="Regenerate"
                @click="onRegenerate"
            />
            <template v-if="apiKey.status === PersonalApiKeyStatus.ACTIVE">
                <q-separator />
                <menu-item
                    icon="sym_o_block"
                    label="Revoke"
                    negative
                    @click="onRevoke"
                />
            </template>
        </action-menu>
    </q-btn>
</template>

<script setup lang="ts">
import type { PersonalApiKeyDto } from '@kleinkram/api-dto/types/user/personal-api-key.dto';
import { PersonalApiKeyStatus } from '@kleinkram/shared';
import ActionMenu from 'components/common/action-menu.vue';
import MenuItem from 'components/common/menu-item.vue';

defineProps<{ apiKey: PersonalApiKeyDto }>();
const emit = defineEmits<{
    activity: [];
    rename: [];
    regenerate: [];
    revoke: [];
}>();

const onActivity = (): void => {
    emit('activity');
};
const onRename = (): void => {
    emit('rename');
};
const onRegenerate = (): void => {
    emit('regenerate');
};
const onRevoke = (): void => {
    emit('revoke');
};
</script>
