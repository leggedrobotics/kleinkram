<template>
    <div>
        <q-btn-toggle
            v-if="hasBothKinds"
            v-model="filter"
            :options="filterOptions"
            unelevated
            no-caps
            dense
            padding="4px 12px"
            toggle-color="grey-10"
            toggle-text-color="white"
            color="white"
            text-color="grey-7"
            class="audit-log__filter"
        />
        <template v-if="days.length > 0">
            <section v-for="{ day, entries } in days" :key="day">
                <h3 class="audit-log__day">{{ day }}</h3>
                <div class="audit-log__rows">
                    <AuditLogRow
                        v-for="entry in entries"
                        :key="entry.event.uuid"
                        :entry="entry"
                        :unreadable-versions="unreadableVersions"
                        :hide-action="hideAction"
                        :file-uuid="fileUuid"
                        :can-revoke-links="canRevokeLinks"
                    />
                </div>
            </section>
        </template>
        <div v-else class="text-grey-7 q-pa-md text-center">No events</div>
        <q-btn
            v-if="hasOlder"
            flat
            no-caps
            color="primary"
            label="Show older events"
            class="q-mt-sm"
            @click="loadOlder"
        />
    </div>
</template>

<script setup lang="ts">
import type { FileEventsDto } from '@kleinkram/api-dto/types/file/file-event.dto';
import type { FileVersionDto } from '@kleinkram/api-dto/types/file/file-version.dto';
import { FileState } from '@kleinkram/shared';
import { computed, ref } from 'vue';
import {
    AuditLogFilter,
    filterEvents,
    groupByDay,
    isDownload,
    toEntries,
} from './audit-log/audit-log-entries';
import AuditLogRow from './audit-log/audit-log-row.vue';

const {
    events,
    versions = [],
    hideAction,
    fileUuid,
    canRevokeLinks,
    hasOlder,
} = defineProps<{
    events: FileEventsDto;
    /** The versions of the file, if the events are those of one file */
    versions?: FileVersionDto[];
    /** Every event is from the same action */
    hideAction?: boolean;
    /** The file the events belong to, if they all belong to one */
    // eslint-disable-next-line vue/require-default-prop
    fileUuid?: string | undefined;
    /** The user may revoke download links created by others */
    canRevokeLinks?: boolean;
    /** Older events exist than those given */
    hasOlder?: boolean;
}>();

const emit = defineEmits<{ loadOlder: [] }>();
const loadOlder = (): void => {
    emit('loadOlder');
};

const filter = ref<AuditLogFilter>('all');
const filterOptions: { label: string; value: AuditLogFilter }[] = [
    { label: 'All', value: 'all' },
    { label: 'Changes', value: 'changes' },
    { label: 'Downloads', value: 'downloads' },
];

const hasBothKinds = computed(() => {
    const downloads = events.data.filter((event) => isDownload(event)).length;
    return downloads > 0 && downloads < events.data.length;
});

const days = computed(() =>
    groupByDay(
        toEntries(
            filterEvents(
                events.data,
                hasBothKinds.value ? filter.value : 'all',
            ),
            !hideAction,
        ),
    ),
);

const unreadableVersions = computed(
    () =>
        new Set(
            versions
                .filter(({ state }) =>
                    (
                        [FileState.ERROR, FileState.CORRUPTED] as FileState[]
                    ).includes(state),
                )
                .map(({ versionNumber }) => versionNumber),
        ),
);
</script>

<style scoped>
.audit-log__filter {
    border: 1px solid #e0e0e0;
    border-radius: 4px;
}

.audit-log__day {
    margin: 16px 0 6px;
    color: #525252;
    font-size: 12px;
    font-weight: 600;
    line-height: 1.4;
}

.audit-log__rows {
    border: 1px solid #e0e0e0;
    border-radius: 6px;
    background: #ffffff;
}
</style>
