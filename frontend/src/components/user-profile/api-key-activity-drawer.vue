<template>
    <q-drawer
        :model-value="apiKey !== undefined"
        side="right"
        :width="$q.screen.lt.md ? $q.screen.width : 640"
        bordered
        overlay
        :behavior="$q.screen.lt.md ? 'mobile' : 'desktop'"
        @update:model-value="onOpenChange"
    >
        <template v-if="apiKey">
            <drawer-header
                title="Activity"
                :subtitle="apiKey.name"
                @close="close"
            >
                <template #caption>
                    {{ apiKey.displayHint }} · {{ apiKeySummary(apiKey) }}
                </template>
            </drawer-header>
            <q-separator />

            <div class="key-activity">
                <section>
                    <h3 class="key-activity__heading">Files</h3>
                    <div v-if="files.isError.value" class="key-activity__muted">
                        Could not load the file changes.
                    </div>
                    <div
                        v-else-if="
                            fileEvents.length === 0 && !files.isLoading.value
                        "
                        class="key-activity__muted"
                    >
                        No files changed with this key.
                    </div>
                    <div
                        v-for="event in fileEvents"
                        :key="event.uuid"
                        class="key-activity__file"
                    >
                        <q-icon
                            :name="describe(event).icon"
                            :color="describe(event).color"
                            size="18px"
                        />
                        <span class="text-weight-medium">{{
                            describe(event).label
                        }}</span>
                        <router-link
                            v-if="event.file"
                            :to="{
                                name: 'FilePage',
                                params: {
                                    projectUuid: event.file.projectUuid,
                                    missionUuid: event.file.missionUuid,
                                    file_uuid: event.file.uuid,
                                },
                            }"
                            class="key-activity__link ellipsis"
                        >
                            {{ event.file.filename }}
                        </router-link>
                        <q-space />
                        <span class="key-activity__muted">{{
                            formatDate(new Date(event.createdAt))
                        }}</span>
                    </div>
                    <pager
                        v-model="filePage"
                        :take="FILE_TAKE"
                        :count="files.data.value?.count ?? 0"
                    />
                </section>

                <section>
                    <h3 class="key-activity__heading">Requests</h3>
                    <div
                        v-if="requests.isError.value"
                        class="key-activity__muted"
                    >
                        Could not load the requests.
                    </div>
                    <q-markup-table
                        v-else
                        flat
                        bordered
                        dense
                        separator="horizontal"
                    >
                        <thead>
                            <tr>
                                <th class="text-left">Time</th>
                                <th class="text-left">Request</th>
                                <th class="text-left">Status</th>
                                <th class="text-left">IP</th>
                            </tr>
                        </thead>
                        <tbody>
                            <tr v-if="requestRows.length === 0">
                                <td colspan="4" class="key-activity__muted">
                                    No requests in the last
                                    {{ API_KEY_REQUEST_RETENTION_DAYS }} days.
                                </td>
                            </tr>
                            <tr
                                v-for="(request, index) in requestRows"
                                :key="index"
                            >
                                <td class="key-activity__muted">
                                    {{
                                        formatDate(new Date(request.createdAt))
                                    }}
                                </td>
                                <td class="key-activity__request">
                                    <div class="key-activity__request-line">
                                        <span class="key-activity__muted">{{
                                            request.method
                                        }}</span>
                                        <code :title="request.url">{{
                                            request.url
                                        }}</code>
                                    </div>
                                </td>
                                <td
                                    :class="{
                                        'text-negative': request.status >= 400,
                                    }"
                                >
                                    {{ request.status }}
                                </td>
                                <td class="key-activity__muted">
                                    {{ request.ip ?? '' }}
                                </td>
                            </tr>
                        </tbody>
                    </q-markup-table>
                    <div class="key-activity__footer">
                        <span class="key-activity__muted">
                            Kept for {{ API_KEY_REQUEST_RETENTION_DAYS }} days
                        </span>
                        <pager
                            v-model="requestPage"
                            :take="REQUEST_TAKE"
                            :count="requests.data.value?.count ?? 0"
                        />
                    </div>
                </section>
            </div>
        </template>
    </q-drawer>
</template>

<script setup lang="ts">
import type { PersonalApiKeyDto } from '@kleinkram/api-dto/types/user/personal-api-key.dto';
import { API_KEY_REQUEST_RETENTION_DAYS } from '@kleinkram/shared';
import { keepPreviousData, useQuery } from '@tanstack/vue-query';
import DrawerHeader from 'components/common/drawer-header.vue';
import { describe } from 'components/inspect-file/audit-log/audit-log-entries';
import Pager from 'components/user-profile/api-key-activity-pager.vue';
import { apiKeySummary } from 'src/services/api-key-labels';
import { formatDate } from 'src/services/date-formating';
import {
    getApiKeyFileEvents,
    getApiKeyRequests,
} from 'src/services/queries/api-key';
import { computed, ref, watch } from 'vue';

const FILE_TAKE = 10;
const REQUEST_TAKE = 20;

const properties = defineProps<{
    /** The key to show; none closes the drawer */

    apiKey?: PersonalApiKeyDto;
}>();
const emit = defineEmits<{ close: [] }>();

const close = (): void => {
    emit('close');
};
const onOpenChange = (open: boolean): void => {
    if (!open) close();
};

const filePage = ref(0);
const requestPage = ref(0);
watch(
    () => properties.apiKey?.uuid,
    () => {
        filePage.value = 0;
        requestPage.value = 0;
    },
);

const uuid = computed(() => properties.apiKey?.uuid ?? '');

const files = useQuery({
    queryKey: computed(() => [
        'api-key-file-events',
        uuid.value,
        filePage.value,
    ]),
    queryFn: () =>
        getApiKeyFileEvents(uuid.value, FILE_TAKE, filePage.value * FILE_TAKE),
    enabled: computed(() => uuid.value !== ''),
    placeholderData: keepPreviousData,
});

const requests = useQuery({
    queryKey: computed(() => [
        'api-key-requests',
        uuid.value,
        requestPage.value,
    ]),
    queryFn: () =>
        getApiKeyRequests(
            uuid.value,
            REQUEST_TAKE,
            requestPage.value * REQUEST_TAKE,
        ),
    enabled: computed(() => uuid.value !== ''),
    placeholderData: keepPreviousData,
});

const fileEvents = computed(() => files.data.value?.data ?? []);
const requestRows = computed(() => requests.data.value?.data ?? []);
</script>

<style scoped>
.key-activity {
    display: flex;
    flex-direction: column;
    gap: 24px;
    padding: 16px 24px;
}

.key-activity__heading {
    font-size: 14px;
    font-weight: 600;
    line-height: 20px;
    margin: 0 0 8px;
}

.key-activity__muted {
    color: #6f6f6f;
    font-size: 12px;
}

.key-activity__file {
    align-items: center;
    display: flex;
    gap: 8px;
    padding: 4px 0;
}

.key-activity__link {
    color: inherit;
    min-width: 0;
}

/* the request column takes the free width; long paths end in an ellipsis */
.key-activity__request {
    max-width: 0;
    width: 100%;
}

.key-activity__request-line {
    display: flex;
    gap: 4px;
}

.key-activity__request code {
    font-size: 12px;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.key-activity__footer {
    align-items: center;
    display: flex;
    justify-content: space-between;
    margin-top: 8px;
}
</style>
