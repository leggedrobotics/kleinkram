<template>
    <div v-if="access" class="my-access-row">
        <UserAvatar :avatar-url="user?.avatarUrl" class="q-mr-sm" />
        <div class="my-access-row__name">
            <div class="my-access-row__label">You</div>
            <div class="my-access-row__via">{{ viaLabel(access) }}</div>
        </div>
        <div class="my-access-row__rights">
            {{ rightsLabel(access.rights) }}
        </div>
    </div>
</template>

<script setup lang="ts">
import UserAvatar from 'components/common/user-avatar.vue';
import { rightsLabel, viaLabel } from 'components/my-access/my-access-labels';
import { useMyAccess, useUser } from 'src/hooks/query-hooks';
import { toRef } from 'vue';

/**
 * The current user's effective rights, pinned above the access list. It is
 * computed from the entries below, so it has no controls of its own.
 */
const props = defineProps<{ projectUuid: string }>();

const { data: user } = useUser();
const { data: access } = useMyAccess(toRef(props, 'projectUuid'));
</script>

<style scoped>
/* $highlight (blue 10) */
.my-access-row {
    display: flex;
    align-items: center;
    margin-bottom: 12px;
    padding: 8px 12px;
    border-radius: 4px;
    background: #edf5ff;
}

.my-access-row__name {
    min-width: 0;
}

/* $text-primary */
.my-access-row__label {
    color: #161616;
    font-size: 14px;
    line-height: 18px;
}

/* $text-secondary */
.my-access-row__via {
    color: #525252;
    font-size: 12px;
    line-height: 16px;
}

.my-access-row__rights {
    margin-left: auto;
    color: #161616;
    font-weight: 500;
}
</style>
