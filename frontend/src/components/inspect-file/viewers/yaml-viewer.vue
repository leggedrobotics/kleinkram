<template>
    <div class="bg-grey-1 q-pa-md rounded-borders yaml-viewer">
        <!-- eslint-disable-next-line vue/no-v-html -- highlight.js escapes the text it wraps -->
        <pre v-if="highlighted" class="q-ma-none" v-html="highlighted" />
        <pre v-else class="q-ma-none">{{ content }}</pre>
    </div>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue';

const properties = defineProps<{ content: string }>();

const highlighted = ref<string>();

// Loaded on first use, so pages without YAML do not carry the highlighter.
const loadHighlighter = async () => {
    const [{ default: hljs }, { default: yaml }] = await Promise.all([
        import('highlight.js/lib/core'),
        import('highlight.js/lib/languages/yaml'),
    ]);
    hljs.registerLanguage('yaml', yaml);
    return hljs;
};

watch(
    () => properties.content,
    async (content) => {
        highlighted.value = undefined;
        const hljs = await loadHighlighter();
        if (content !== properties.content) return;
        highlighted.value = hljs.highlight(content, { language: 'yaml' }).value;
    },
    { immediate: true },
);
</script>

<style scoped>
.yaml-viewer {
    border: 1px solid #e0e0e0;
    max-width: 100%;
    min-width: 0;
    overflow-x: auto;
}

.yaml-viewer pre {
    font-family: monospace;
    font-size: 13px;
    color: #161616;
}

/* Carbon's code colors on a light background */
.yaml-viewer :deep(.hljs-attr) {
    color: #0043ce;
}

.yaml-viewer :deep(.hljs-string) {
    color: #198038;
}

.yaml-viewer :deep(.hljs-number),
.yaml-viewer :deep(.hljs-literal) {
    color: #8a3ffc;
}

.yaml-viewer :deep(.hljs-comment) {
    color: #6f6f6f;
    font-style: italic;
}

.yaml-viewer :deep(.hljs-bullet),
.yaml-viewer :deep(.hljs-meta) {
    color: #525252;
}

.yaml-viewer :deep(.hljs-type),
.yaml-viewer :deep(.hljs-keyword) {
    color: #9f1853;
}
</style>
