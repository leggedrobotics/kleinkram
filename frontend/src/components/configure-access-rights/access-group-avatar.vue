<template>
    <q-avatar
        v-if="showPicture"
        size="32px"
        class="access-group-avatar q-mr-sm"
    >
        <img :src="avatarUrl!" alt="" @error="onPictureError" />
    </q-avatar>
    <q-icon
        v-else
        :name="icon"
        class="access-group-avatar access-group-avatar--icon bg-grey-3 q-mr-sm"
        size="20px"
    />
</template>

<script setup lang="ts">
import { AccessGroupType } from '@kleinkram/shared';
import { computed, ref, watch } from 'vue';

const properties = defineProps<{
    type: AccessGroupType;
    /** Profile picture of the user of a primary group; else the icon shows */
    avatarUrl?: string | null;
}>();

/** A picture that cannot be loaded falls back to the icon */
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
    () =>
        properties.type === AccessGroupType.PRIMARY &&
        !!properties.avatarUrl &&
        !pictureFailed.value,
);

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

<style scoped>
.access-group-avatar {
    flex: none;
}

/* 20px icon in a 32px circle, the size of the picture */
.access-group-avatar--icon {
    padding: 6px;
    border-radius: 50%;
}
</style>
