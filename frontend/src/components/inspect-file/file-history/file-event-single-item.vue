<template>
    <q-item class="q-py-sm" clickable>
        <FileEventIcon :type="event.type" />
        <q-item-section>
            <q-item-label>
                {{ formatEventType(event.type) }}
                <FileEventAttribution
                    :event="event"
                    :hide-action-attribution="hideActionAttribution ?? false"
                />
                <FileEventFileInfo :file="event.file" />
            </q-item-label>
            <q-item-label v-if="event.details?.generatedFilename" caption>
                &rarr; {{ event.details.generatedFilename }}
            </q-item-label>
            <q-item-label v-if="event.details?.sourceFilename" caption>
                &larr; {{ event.details.sourceFilename }}
            </q-item-label>
            <q-item-label v-if="versionLabel" caption>
                {{ versionLabel }}
            </q-item-label>
            <q-item-label v-if="$q.screen.xs" caption class="text-grey-6">
                {{ formatDate(event.createdAt) }}
            </q-item-label>
        </q-item-section>
        <q-item-section v-if="!$q.screen.xs" side style="padding-right: 40px">
            <div class="text-caption text-grey-6">
                {{ formatDate(event.createdAt) }}
            </div>
        </q-item-section>
    </q-item>
</template>

<script setup lang="ts">
import type { FileEventDto } from '@kleinkram/api-dto/types/file/file-event.dto';
import { FileEventType } from '@kleinkram/shared';
import { useQuasar } from 'quasar';
import { formatDate } from 'src/services/date-formating';
import { computed } from 'vue';
import FileEventAttribution from './file-event-attribution.vue';
import FileEventFileInfo from './file-event-file-info.vue';
import FileEventIcon from './file-event-icon.vue';
import { formatEventType } from './utilities';

const properties = defineProps<{
    event: FileEventDto;
    hideActionAttribution?: boolean;
}>();

const $q = useQuasar();

/**
 * Files that only ever had one version would show "Version 1" on every single
 * event, so the version is only called out once it tells the reader something.
 */
const versionLabel = computed(() => {
    const { versionNumber, restoredVersionNumber } = properties.event
        .details as {
        versionNumber?: number;
        restoredVersionNumber?: number;
    };
    if (typeof versionNumber !== 'number') return;
    if (typeof restoredVersionNumber === 'number') {
        return `Version ${versionNumber.toString()}, from version ${restoredVersionNumber.toString()}`;
    }
    return versionNumber > 1 ||
        properties.event.type === FileEventType.VERSION_DELETED
        ? `Version ${versionNumber.toString()}`
        : undefined;
});
</script>
