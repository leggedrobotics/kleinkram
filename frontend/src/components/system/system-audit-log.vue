<template>
    <div class="audit-log">
        <div class="audit-log__filters row items-center">
            <app-search-bar
                v-if="!scope"
                v-model="search"
                placeholder="File, group, mission, project or account"
                class="audit-log__search"
            />
            <q-btn-toggle
                v-if="!scope"
                v-model="area"
                :options="areaOptions"
                no-caps
                unelevated
                dense
                toggle-color="primary"
                color="white"
                text-color="grey-9"
                class="audit-log__areas button-border"
            />
            <q-select
                v-model="type"
                :options="typeOptions"
                label="Event"
                dense
                outlined
                clearable
                emit-value
                map-options
                options-dense
                class="audit-log__select"
            />
            <q-select
                v-model="actor"
                :options="actorOptions"
                label="Actor"
                dense
                outlined
                clearable
                use-input
                input-debounce="300"
                option-label="name"
                options-dense
                class="audit-log__select"
                @filter="filterActors"
            >
                <template #no-option>
                    <q-item>
                        <q-item-section class="text-grey-7">
                            Type a name or email
                        </q-item-section>
                    </q-item>
                </template>
            </q-select>
            <q-chip
                v-if="apiKey"
                removable
                dense
                icon="sym_o_key"
                class="audit-log__key"
                @remove="clearApiKey"
            >
                Personal API key “{{ apiKey.name }}”
            </q-chip>
            <q-select
                v-model="period"
                :options="periodOptions"
                label="Time"
                dense
                outlined
                emit-value
                map-options
                options-dense
                class="audit-log__select"
            />
            <q-space />
            <div class="audit-log__live row items-center no-wrap">
                <span
                    class="audit-log__dot"
                    :class="{ 'audit-log__dot--on': isPolling }"
                />
                <q-toggle v-model="live" label="Live" dense />
                <q-tooltip>
                    {{
                        isPolling
                            ? 'Checks for new entries every 10 seconds'
                            : !live
                              ? 'New entries appear after a refresh'
                              : !apiReachable
                                ? 'Paused while the server cannot be reached'
                                : 'Paused while you look at older entries'
                    }}
                </q-tooltip>
            </div>
            <q-btn
                flat
                no-caps
                class="button-border"
                icon="sym_o_download"
                label="Export CSV"
                :disable="rows.length === 0"
                @click="exportCsv"
            />
        </div>

        <div
            v-if="isError && rows.length === 0"
            class="audit-log__error column items-center"
        >
            <div>
                Could not load the audit log: {{ getErrorMessage(error) }}
            </div>
            <q-btn
                flat
                no-caps
                class="button-border"
                icon="sym_o_refresh"
                label="Retry"
                :loading="isFetching"
                @click="retry"
            />
        </div>
        <app-table
            v-else
            :table-id="scope ? `${scope.kind}-audit-log` : 'system-audit-log'"
            flat
            bordered
            :rows="rows"
            :columns="columns"
            row-key="uuid"
            :loading="isFetching && !isFetchingNextPage"
            :pagination="{ rowsPerPage: 0 }"
            hide-bottom
            wrap-cells
            :no-data-label="
                hasFilters
                    ? 'No entries match the filters'
                    : 'Nothing has been recorded yet'
            "
        >
            <template #body-cell-createdAt="props">
                <q-td :props="props" class="audit-log__time">
                    <app-timestamp :value="props.row.createdAt" />
                </q-td>
            </template>
            <template #body-cell-actor="props">
                <q-td :props="props">
                    <div v-if="props.row.actor" class="ellipsis">
                        {{ props.row.actor.name }}
                    </div>
                    <div v-else class="text-grey-7">Kleinkram</div>
                    <div
                        v-if="props.row.action"
                        class="text-caption text-grey-7 ellipsis"
                    >
                        via {{ props.row.action.name }}
                    </div>
                    <div
                        v-else-if="props.row.credential"
                        class="text-caption text-grey-7 ellipsis"
                    >
                        <a
                            v-if="props.row.credential.apiKey?.uuid"
                            href="#"
                            class="audit-log__credential-link"
                            @click.prevent="() => filterByKey(props.row)"
                        >
                            {{ credentialLabel(props.row.credential) }}
                            <q-tooltip>Show only events of this key</q-tooltip>
                        </a>
                        <template v-else>
                            {{ credentialLabel(props.row.credential) }}
                        </template>
                    </div>
                </q-td>
            </template>
            <template #body-cell-event="props">
                <q-td :props="props">
                    <div>
                        <template
                            v-for="(part, index) in describeEntry(props.row)"
                            :key="index"
                        >
                            <span
                                :class="{
                                    'text-weight-medium': part.strong,
                                }"
                                >{{ part.text }}</span
                            >
                        </template>
                    </div>
                    <code class="audit-log__code cursor-pointer">
                        {{ AREA_LABELS[props.row.area as AuditArea] }} ·
                        {{ props.row.type }}
                        <q-menu class="audit-log__details">
                            <dl
                                v-if="
                                    props.row.ipAddress || props.row.userAgent
                                "
                                class="audit-log__origin"
                            >
                                <template v-if="props.row.ipAddress">
                                    <dt>IP address</dt>
                                    <dd>{{ props.row.ipAddress }}</dd>
                                </template>
                                <template v-if="props.row.userAgent">
                                    <dt>User agent</dt>
                                    <dd>{{ props.row.userAgent }}</dd>
                                </template>
                            </dl>
                            <pre>{{
                                JSON.stringify(props.row.details, null, 2)
                            }}</pre>
                        </q-menu>
                    </code>
                    <div
                        v-if="$q.screen.xs"
                        class="text-caption text-grey-7 q-mt-xs"
                    >
                        {{ props.row.actor?.name ?? 'Kleinkram' }}
                        <a
                            v-if="props.row.credential?.apiKey?.uuid"
                            href="#"
                            class="audit-log__credential-link"
                            @click.prevent="() => filterByKey(props.row)"
                        >
                            {{ credentialLabel(props.row.credential) }}
                        </a>
                        <span v-else-if="props.row.credential">
                            {{ credentialLabel(props.row.credential) }}
                        </span>
                        <span v-if="props.row.target.mission">
                            · {{ props.row.target.mission.name }}
                        </span>
                    </div>
                </q-td>
            </template>
            <template #body-cell-target="props">
                <q-td :props="props">
                    <router-link
                        v-if="targetRoute(props.row)"
                        :to="targetRoute(props.row)!"
                        class="text-primary ellipsis block"
                    >
                        {{ props.row.target.name }}
                    </router-link>
                    <div v-else class="ellipsis">
                        {{ props.row.target.name }}
                    </div>
                    <div
                        v-if="props.row.target.project"
                        class="text-caption text-grey-7 ellipsis"
                    >
                        {{ props.row.target.project.name }}
                        <template v-if="props.row.target.mission">
                            / {{ props.row.target.mission.name }}
                        </template>
                    </div>
                </q-td>
            </template>
        </app-table>

        <div v-if="hasNextPage" class="row justify-center q-mt-md">
            <q-btn
                flat
                no-caps
                class="button-border"
                label="Load older entries"
                :loading="isFetchingNextPage"
                @click="loadMore"
            />
        </div>
    </div>
</template>

<script setup lang="ts">
import type {
    SystemAuditLogDto,
    SystemAuditLogEntryDto,
    SystemAuditLogQueryDto,
} from '@kleinkram/api-dto/types/system-audit-log.dto';
import type { UserSearchResultDto } from '@kleinkram/api-dto/types/user/user-search.dto';
import { AuditArea } from '@kleinkram/shared';
import { useInfiniteQuery } from '@tanstack/vue-query';
import AppSearchBar from 'components/common/app-search-bar.vue';
import AppTable from 'components/common/app-table.vue';
import AppTimestamp from 'components/common/app-timestamp.vue';
import {
    AREA_LABELS,
    describeEntry,
    EVENT_TYPES,
} from 'components/system/audit-log-description';
import { exportFile, type QTableColumn, useQuasar } from 'quasar';
import { apiReachable } from 'src/api/axios';
import { credentialLabel } from 'src/services/audit-credential-labels';
import { getErrorMessage } from 'src/services/error-handling';
import { notify } from 'src/services/notify';
import {
    type AuditLogScope,
    getScopedAuditLog,
    getSystemAuditLog,
} from 'src/services/queries/system';
import { searchUsers } from 'src/services/queries/user';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { RouteLocationRaw } from 'vue-router';

const POLL_INTERVAL_MS = 10_000;
const PAGE_SIZE = 50;
const DAY_MS = 24 * 60 * 60 * 1000;

const { scope } = defineProps<{
    /** The project or mission whose log to show; the whole instance without */
    scope?: AuditLogScope;
}>();

const $q = useQuasar();

const search = ref('');
const area = ref<AuditArea | 'all'>('all');
const type = ref<string | null>(null);
const actor = ref<UserSearchResultDto | null>(null);
const period = ref<number>(0);
const apiKey = ref<{ uuid: string; name: string } | null>(null);
const live = ref(true);

const areaOptions = [
    { label: 'All', value: 'all' },
    ...Object.values(AuditArea).map((value) => ({
        label: AREA_LABELS[value],
        value,
    })),
];

const periodOptions = [
    { label: 'Any time', value: 0 },
    { label: 'Last 24 hours', value: 1 },
    { label: 'Last 7 days', value: 7 },
    { label: 'Last 30 days', value: 30 },
];

/** The areas a project's or mission's log holds */
const SCOPE_AREAS: Record<AuditLogScope['kind'], AuditArea[]> = {
    project: [AuditArea.PROJECT, AuditArea.ACCESS],
    mission: [AuditArea.PROJECT],
};

const typeOptions = computed(() =>
    (scope
        ? SCOPE_AREAS[scope.kind]
        : area.value === 'all'
          ? Object.values(AuditArea)
          : [area.value]
    ).flatMap((value) =>
        EVENT_TYPES[value].map((eventType) => ({
            label: eventType,
            value: eventType,
        })),
    ),
);

watch(area, () => {
    if (type.value && !typeOptions.value.some((o) => o.value === type.value))
        type.value = null;
});

const actorOptions = ref<UserSearchResultDto[]>([]);
function filterActors(value: string, update: (callback: () => void) => void) {
    searchUsers(value)
        .then((result) => {
            update(() => {
                actorOptions.value = result.users;
            });
        })
        .catch(() => {
            update(() => {
                actorOptions.value = [];
            });
        });
}

type AuditLogFilters = Pick<
    SystemAuditLogQueryDto,
    'search' | 'area' | 'type' | 'actorUuid' | 'apiKeyUuid' | 'from'
>;

const filters = computed<AuditLogFilters>(() => ({
    ...(scope
        ? {}
        : {
              search: search.value || undefined,
              area: area.value === 'all' ? undefined : area.value,
          }),
    type: type.value ?? undefined,
    actorUuid: actor.value?.uuid,
    apiKeyUuid: apiKey.value?.uuid,
    from:
        period.value > 0
            ? new Date(Date.now() - period.value * DAY_MS)
            : undefined,
}));

const hasFilters = computed(
    () =>
        search.value !== '' ||
        area.value !== 'all' ||
        type.value !== null ||
        actor.value !== null ||
        apiKey.value !== null ||
        period.value > 0,
);

const {
    data,
    error,
    isError,
    isPending,
    isFetching,
    isFetchingNextPage,
    hasNextPage,
    fetchNextPage,
    refetch,
} = useInfiniteQuery({
    queryKey: computed(() => ['systemAuditLog', scope, filters.value]),
    queryFn: ({ pageParam }) =>
        fetchPage({
            ...filters.value,
            take: PAGE_SIZE,
            cursor: pageParam,
        }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage: SystemAuditLogDto) =>
        lastPage.nextCursor ?? undefined,
});

function fetchPage(query: SystemAuditLogQueryDto): Promise<SystemAuditLogDto> {
    if (!scope) return getSystemAuditLog(query);
    return getScopedAuditLog(scope, {
        take: query.take,
        cursor: query.cursor,
        newerThan: query.newerThan,
        from: query.from,
        to: query.to,
        type: query.type,
        actorUuid: query.actorUuid,
        apiKeyUuid: query.apiKeyUuid,
    });
}

/** Entries the live poll found after the first page was loaded */
const fresh = ref<SystemAuditLogEntryDto[]>([]);
const filterKey = computed(() => JSON.stringify(filters.value));
watch(filterKey, () => {
    fresh.value = [];
});

/** The server's order: `sortKey`, then `uuid`, both descending */
const newestFirst = (
    a: SystemAuditLogEntryDto,
    b: SystemAuditLogEntryDto,
): number => b.sortKey - a.sortKey || b.uuid.localeCompare(a.uuid);

const rows = computed<SystemAuditLogEntryDto[]>(() => {
    const loaded = data.value?.pages.flatMap((page) => page.data) ?? [];
    const seen = new Set(loaded.map((entry) => entry.uuid));
    // a refresh can load entries newer than some polled ones, so the two
    // lists are merged by time rather than stacked
    return [
        ...fresh.value.filter((entry) => !seen.has(entry.uuid)),
        ...loaded,
    ].toSorted(newestFirst);
});

// New entries go on top, so polling waits while the reader is further down
// and would see the table jump.
const scrollY = ref(0);
const onScroll = (): void => {
    scrollY.value = window.scrollY;
};
onMounted(() => {
    window.addEventListener('scroll', onScroll, { passive: true });
});

const isPolling = computed(
    () =>
        live.value &&
        scrollY.value < 200 &&
        !isPending.value &&
        apiReachable.value,
);

async function poll(): Promise<void> {
    const newest = rows.value[0];
    if (newest === undefined) {
        if (!isFetching.value) await refetch();
        return;
    }
    const key = filterKey.value;
    const query = { ...filters.value, newerThan: new Date(newest.createdAt) };
    const newer: SystemAuditLogEntryDto[] = [];
    let cursor: string | undefined;
    do {
        const page = await fetchPage({
            ...query,
            take: PAGE_SIZE,
            cursor,
        });
        newer.push(...page.data);
        cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined && filterKey.value === key);
    if (filterKey.value !== key) return;
    const known = new Set(rows.value.map((entry) => entry.uuid));
    const added = newer.filter((entry) => !known.has(entry.uuid));
    if (added.length > 0) fresh.value = [...added, ...fresh.value];
}

async function retry(): Promise<void> {
    await refetch();
}

let timer: ReturnType<typeof setInterval> | undefined;
watch(
    isPolling,
    (polling) => {
        clearInterval(timer);
        timer = polling
            ? setInterval(() => {
                  poll().catch(() => {
                      // retried on the next tick
                  });
              }, POLL_INTERVAL_MS)
            : undefined;
    },
    { immediate: true },
);
onBeforeUnmount(() => {
    clearInterval(timer);
    window.removeEventListener('scroll', onScroll);
});

function clearApiKey(): void {
    apiKey.value = null;
}

function filterByKey(entry: SystemAuditLogEntryDto): void {
    const key = entry.credential?.apiKey;
    if (key?.uuid) apiKey.value = { uuid: key.uuid, name: key.name };
}

async function loadMore(): Promise<void> {
    await fetchNextPage();
}

function targetRoute(entry: SystemAuditLogEntryDto): RouteLocationRaw | null {
    const { target } = entry;
    if (target.uuid === null) return null;
    if (target.kind === 'group') {
        return { name: 'AccessGroupDetailPage', params: { uuid: target.uuid } };
    }
    if (target.kind === 'project') {
        return { name: 'MissionsPage', params: { projectUuid: target.uuid } };
    }
    if (target.kind === 'mission' && target.project?.uuid) {
        return {
            name: 'FilesPage',
            params: {
                projectUuid: target.project.uuid,
                missionUuid: target.uuid,
            },
        };
    }
    if (
        target.kind === 'file' &&
        target.mission?.uuid &&
        target.project?.uuid
    ) {
        return {
            name: 'FilePage',
            params: {
                projectUuid: target.project.uuid,
                missionUuid: target.mission.uuid,
                // eslint-disable-next-line @typescript-eslint/naming-convention
                file_uuid: target.uuid,
            },
        };
    }
    return null;
}

const columns = computed<QTableColumn<SystemAuditLogEntryDto>[]>(() => [
    {
        name: 'createdAt',
        label: 'Time',
        field: 'createdAt',
        align: 'left',
        style: 'width: 150px',
    },
    ...($q.screen.xs
        ? []
        : [
              {
                  name: 'actor',
                  label: 'Actor',
                  field: (row: SystemAuditLogEntryDto) => row.actor?.name,
                  align: 'left' as const,
                  style: 'width: 180px',
              },
          ]),
    { name: 'event', label: 'Event', field: 'type', align: 'left' },
    ...($q.screen.xs || scope?.kind === 'mission'
        ? []
        : [
              {
                  name: 'target',
                  label: 'Target',
                  field: (row: SystemAuditLogEntryDto) => row.target.name,
                  align: 'left' as const,
                  style: 'width: 240px',
              },
          ]),
]);

/** Quoted, and with a leading `'` where a spreadsheet would read a formula */
const csvCell = (value: string): string => {
    const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
    return `"${text.replaceAll('"', '""')}"`;
};

function exportCsv(): void {
    const header = [
        'time',
        'actor',
        'action',
        'credential',
        'api_key',
        'api_key_uuid',
        'area',
        'type',
        'event',
        'target',
        'project',
        'mission',
        'details',
        'ip_address',
        'user_agent',
    ];
    const lines = rows.value.map((entry) =>
        [
            new Date(entry.createdAt).toISOString(),
            entry.actor?.name ?? '',
            entry.action?.name ?? '',
            entry.credential?.kind ?? '',
            entry.credential?.apiKey?.name ?? '',
            entry.credential?.apiKey?.uuid ?? '',
            entry.area,
            entry.type,
            describeEntry(entry)
                .map((part) => part.text)
                .join(''),
            entry.target.name,
            entry.target.project?.name ?? '',
            entry.target.mission?.name ?? '',
            JSON.stringify(entry.details),
            entry.ipAddress ?? '',
            entry.userAgent ?? '',
        ]
            .map((value) => csvCell(value))
            .join(','),
    );
    const day = new Date().toISOString().slice(0, 10);
    const status = exportFile(
        `kleinkram-audit-log-${day}.csv`,
        [header.join(','), ...lines].join('\n'),
        'text/csv',
    );
    if (status !== true) notify.error('Your browser blocked the download');
}
</script>

<style scoped>
.audit-log__credential-link {
    color: inherit;
}

.audit-log__filters {
    gap: 8px;
    margin-bottom: 12px;
}

.audit-log__error {
    gap: 12px;
    padding: 32px 16px;
    border: 1px solid #e0e0e0;
    border-radius: 4px;
    text-align: center;
}

.audit-log__search {
    width: 260px;
}

.audit-log__select {
    width: 170px;
}

.audit-log :deep(td) {
    vertical-align: top;
}

.audit-log__areas :deep(.q-btn) {
    padding: 4px 12px;
}

.audit-log__live {
    gap: 8px;
    padding: 0 8px;
}

.audit-log__dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: #a8a8a8;
}

.audit-log__dot--on {
    background: #24a148;
    box-shadow: 0 0 0 3px rgb(36 161 72 / 20%);
}

.audit-log__time {
    white-space: nowrap;
}

.audit-log__code {
    display: inline-block;
    margin-top: 2px;
    font-size: 0.75rem;
    color: #6f6f6f;
}

.audit-log__origin {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    gap: 4px 12px;
    max-width: 480px;
    margin: 0;
    padding: 12px 12px 0;
    font-size: 0.75rem;
}

.audit-log__origin dt {
    color: #6f6f6f;
}

.audit-log__origin dd {
    margin: 0;
    overflow-wrap: anywhere;
}

.audit-log__details pre {
    margin: 0;
    padding: 12px;
    font-size: 0.75rem;
}

@media (max-width: 599px) {
    .audit-log__search,
    .audit-log__select,
    .audit-log__areas {
        width: 100%;
    }
}
</style>
