<template>
    <div v-if="!!user" style="margin: auto 0">
        <q-btn
            round
            flat
            aria-label="Open profile menu"
            :style="user.role === UserRole.ADMIN ? 'border: 3px solid red' : ''"
        >
            <UserAvatar :avatar-url="user['avatarUrl'] || null" />

            <q-menu auto-close style="width: 280px; padding: 8px">
                <q-list style="gap: 4px; display: flex; flex-direction: column">
                    <q-item
                        v-close-popup
                        clickable
                        @click="navigateToUserProfile"
                    >
                        <q-item-section avatar>
                            <q-icon name="sym_o_person" />
                        </q-item-section>
                        <q-item-section>
                            <q-item-section>{{ user['name'] }}</q-item-section>
                        </q-item-section>
                    </q-item>

                    <q-separator />

                    <q-item clickable class="text-error" @click="logout">
                        <q-item-section avatar>
                            <q-icon
                                name="sym_o_logout"
                                style="rotate: 180deg"
                            />
                        </q-item-section>
                        <q-item-section>
                            <q-item-label>Log out</q-item-label>
                        </q-item-section>
                    </q-item>
                </q-list>
            </q-menu>
        </q-btn>
    </div>
</template>
<script setup lang="ts">
import { UserRole } from '@kleinkram/shared';
import UserAvatar from 'components/common/user-avatar.vue';
import { useUser } from 'src/hooks/query-hooks';
import ROUTES from 'src/router/routes';
import { logout } from 'src/services/auth';
import { useRouter } from 'vue-router';

const $router = useRouter();

const { data: user } = useUser();

const navigateToUserProfile = async (): Promise<void> => {
    await $router.push(ROUTES.USER_PROFILE.path);
};
</script>

<style scoped>
.q-item__section--avatar {
    min-width: 0;
}
</style>
