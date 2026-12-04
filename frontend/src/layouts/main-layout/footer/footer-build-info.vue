<template>
    <a
        class="text-placeholder"
        style="text-decoration: none"
        :href="
            'https://github.com/leggedrobotics/kleinkram/releases/tag/v' +
            BUILD_INFO.version
        "
        >{{ BUILD_INFO.version }} ({{
            new Date(BUILD_INFO.timestamp).toLocaleString()
        }})</a
    >
    <footer-separator />
    <a
        class="text-placeholder"
        style="text-decoration: none"
        :href="
            'https://github.com/leggedrobotics/kleinkram/tree/' +
            BUILD_INFO.git.branch
        "
    >
        {{ BUILD_INFO.git.branch }}
    </a>
    <footer-separator />
    <a
        class="text-placeholder"
        style="text-decoration: none"
        :href="
            'https://github.com/leggedrobotics/kleinkram/commit/' +
            BUILD_INFO.git.hash
        "
    >
        {{ BUILD_INFO.git.hash.slice(0, 7) }}
    </a>
</template>

<script setup lang="ts">
// eslint-disable-next-line @typescript-eslint/naming-convention
import BUILD_INFO from 'src/build';
import FooterSeparator from './footer-separator.vue';
</script>
