<template>
    <div
        v-if="hasError"
        class="row items-center q-gutter-x-md text-negative q-pa-md"
    >
        <span>
            <q-icon name="sym_o_warning" /> Could not load the README.
        </span>
        <q-btn
            flat
            dense
            no-caps
            label="Retry"
            class="button-border q-px-sm"
            color="primary"
            :loading="isRetrying"
            @click="retry"
        />
    </div>
    <div v-else>
        <div class="row items-center q-mb-sm text-grey-8">
            <q-icon name="sym_o_description" size="18px" class="q-mr-xs" />
            README.md
            <q-space />
            <span v-if="readme?.updatedAt" class="text-grey-7">
                Updated {{ formatDate(readme.updatedAt) }}
                <template v-if="readme.updatedBy">
                    by {{ readme.updatedBy.name }}
                </template>
            </span>
        </div>

        <MarkdownViewer v-if="readme?.content" :content="readme.content" />
    </div>
</template>

<script setup lang="ts">
import MarkdownViewer from 'components/inspect-file/viewers/markdown-viewer.vue';
import { useProjectReadme } from 'src/composables/use-project-readme';
import { formatDate } from 'src/services/date-formating';
import { toRef } from 'vue';

const properties = defineProps<{ projectUuid: string | undefined }>();

const { readme, hasError, isRetrying, retry } = useProjectReadme(
    toRef(properties, 'projectUuid'),
);
</script>
