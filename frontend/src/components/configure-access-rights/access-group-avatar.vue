<template>
    <UserAvatar
        class="q-mr-sm"
        :avatar-url="type === AccessGroupType.PRIMARY ? avatarUrl : null"
        :icon="icon"
    />
</template>

<script setup lang="ts">
import { AccessGroupType } from '@kleinkram/shared';
import UserAvatar from 'components/common/user-avatar.vue';
import { computed } from 'vue';

const properties = defineProps<{
    type: AccessGroupType;
    /** Profile picture of the user of a primary group; else the icon shows */
    avatarUrl?: string | null;
}>();

const icon = computed(() => {
    switch (properties.type) {
        case AccessGroupType.PRIMARY: {
            return 'sym_o_person';
        }
        case AccessGroupType.PUBLIC: {
            return 'sym_o_public';
        }
        default: {
            return 'sym_o_group';
        }
    }
});
</script>
