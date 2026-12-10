<template>
    <span class="row inline no-wrap items-center">
        <router-link
            v-if="readme"
            :to="{
                name: ROUTES.FILE.routeName,
                params: {
                    projectUuid: readme.mission.project.uuid,
                    missionUuid: readme.mission.uuid,
                    file_uuid: readme.uuid,
                },
            }"
            class="text-grey-8"
        >
            {{ readme.filename }}
        </router-link>
        <q-btn
            v-if="canEdit"
            flat
            dense
            round
            size="sm"
            icon="sym_o_expand_more"
            aria-label="Choose the README file"
        >
            <q-tooltip>Choose the README file</q-tooltip>
            <q-menu auto-close anchor="bottom left" self="top left">
                <q-list dense class="readme-file-picker__list">
                    <q-item-label header>Show as README</q-item-label>
                    <q-item
                        v-for="file in candidates"
                        :key="file.uuid"
                        clickable
                        :active="file.uuid === readme?.uuid"
                        @click="() => choose(file)"
                    >
                        <q-item-section avatar>
                            <q-icon :name="iconOf(file)" size="18px" />
                        </q-item-section>
                        <q-item-section>{{ file.filename }}</q-item-section>
                    </q-item>
                    <q-item v-if="isLoading">
                        <q-item-section class="text-grey-7">
                            Loading files...
                        </q-item-section>
                    </q-item>
                    <template v-if="markedUuid">
                        <q-separator />
                        <q-item clickable @click="reset">
                            <q-item-section avatar>
                                <q-icon name="sym_o_undo" size="18px" />
                            </q-item-section>
                            <q-item-section>Use README.md</q-item-section>
                        </q-item>
                    </template>
                </q-list>
            </q-menu>
        </q-btn>
    </span>
</template>

<script setup lang="ts">
import type { FileDto } from '@kleinkram/api-dto/types/file/file.dto';
import { FileState, FileType } from '@kleinkram/shared';
import { useQuery } from '@tanstack/vue-query';
import { useMarkReadme } from 'src/composables/use-mark-readme';
import { README_FILE_TYPES } from 'src/composables/use-mission-readme';
import ROUTES from 'src/router/routes';
import { fetchFilteredFiles } from 'src/services/queries/file';
import { computed } from 'vue';

const properties = defineProps<{
    missionUuid: string;
    /** The file the mission shows as its README, marked or not. */
    readme: FileDto | undefined;
    /** The file marked as the README; null if README.md is used. */
    markedUuid: string | null | undefined;
    canEdit: boolean;
}>();

const PAGE_SIZE = 100;

// The first page only: a mission with more Markdown files and PDFs than that
// marks the rest from the Files tab.
const candidatesQuery = useQuery({
    queryKey: computed(() => [
        'files',
        properties.missionUuid,
        'readme-candidates',
    ]),
    queryFn: async () => {
        const page = await fetchFilteredFiles({
            missionUUID: properties.missionUuid,
            fileTypes: [...README_FILE_TYPES],
            includeStates: [FileState.OK],
            take: PAGE_SIZE,
            skip: 0,
            sort: 'filename',
            desc: false,
        });
        return page.data;
    },
    enabled: computed(() => properties.canEdit),
});

const candidates = computed(() => candidatesQuery.data.value ?? []);
const isLoading = computed(() => candidatesQuery.isLoading.value);

const iconOf = (file: FileDto): string =>
    file.type === FileType.PDF ? 'sym_o_picture_as_pdf' : 'sym_o_description';

const markReadme = useMarkReadme();

async function choose(file: FileDto): Promise<void> {
    if (file.uuid === properties.readme?.uuid) return;
    await markReadme(properties.missionUuid, file.uuid, file.filename);
}

async function reset(): Promise<void> {
    await markReadme(properties.missionUuid, null, 'README.md');
}
</script>

<style scoped>
.readme-file-picker__list {
    min-width: 220px;
    max-height: 360px;
    overflow-y: auto;
}
</style>
