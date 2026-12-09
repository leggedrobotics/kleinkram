<template>
    <q-avatar
        :size="size"
        class="user-avatar"
        :class="{ 'bg-grey-3': !showPicture }"
    >
        <img
            v-if="showPicture"
            :src="avatarUrl!"
            alt=""
            referrerpolicy="no-referrer"
            @error="onPictureError"
        />
        <q-icon v-else :name="icon" :size="iconSize" />
    </q-avatar>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';

/**
 * A user's profile picture (from the login provider). Without one, or when it
 * cannot be loaded, it shows `icon` in a gray circle of the same size.
 */
const properties = withDefaults(
    defineProps<{
        avatarUrl?: string | null;
        /** CSS size of the circle */
        size?: string;
        icon?: string;
    }>(),
    { avatarUrl: null, size: '32px', icon: 'sym_o_person' },
);

const pictureFailed = ref(false);
watch(
    () => properties.avatarUrl,
    () => {
        pictureFailed.value = false;
    },
);

const onPictureError = (): void => {
    pictureFailed.value = true;
};

const showPicture = computed(
    () => !!properties.avatarUrl && !pictureFailed.value,
);

/** The icon takes 5/8 of the circle, 20px in a 32px circle */
const iconSize = computed(() => {
    const match = /^(\d+(?:\.\d+)?)px$/.exec(properties.size);
    return match ? `${String(Math.round(Number(match[1]) * 0.625))}px` : '';
});
</script>

<style scoped>
.user-avatar {
    flex: none;
}
</style>
