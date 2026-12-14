<template>
    <div class="personal-keys">
        <div class="personal-keys__intro">
            <p>
                API keys let scripts and the CLI (<code>klein login --key</code
                >) act as you, limited to the projects and permission you pick.
                They never get more than your own access.
            </p>
            <q-btn
                flat
                no-caps
                icon="sym_o_add"
                label="Create API key"
                class="bg-button-primary"
                @click="openCreate"
            />
        </div>

        <app-table
            v-model:pagination="pagination"
            table-id="personal-api-keys"
            flat
            :bordered="!$q.screen.xs"
            :grid="$q.screen.xs"
            :rows="keys"
            :columns="columns"
            :visible-columns="visibleColumns"
            row-key="uuid"
            separator="horizontal"
            :loading="isLoading"
            :table-row-class-fn="rowClass"
            @request="onRequest"
        >
            <template #no-data>
                <div v-if="isError" class="personal-keys__empty">
                    <q-icon name="sym_o_error" size="32px" />
                    <span>Could not load your API keys.</span>
                </div>
                <div v-else-if="!isLoading" class="personal-keys__empty">
                    <q-icon name="sym_o_key" size="32px" />
                    <span class="text-weight-medium">No API keys yet</span>
                    <span class="personal-keys__secondary">
                        Create one for a script or for the CLI on a robot or
                        server.
                    </span>
                </div>
            </template>

            <template #body-cell-name="props">
                <q-td :props="props">
                    <div class="text-weight-medium">
                        {{ props.row.name }}
                    </div>
                    <code class="personal-keys__hint">{{
                        props.row.displayHint
                    }}</code>
                </q-td>
            </template>

            <template #body-cell-access="props">
                <q-td :props="props">
                    <span v-if="props.row.allProjects">All projects</span>
                    <template v-else>
                        {{ accessHead(props.row) }}
                        <span
                            v-if="accessMore(props.row) > 0"
                            class="personal-keys__more"
                        >
                            +{{ accessMore(props.row) }} more
                            <q-tooltip>{{
                                apiKeyAccessLabel(props.row)
                            }}</q-tooltip>
                        </span>
                    </template>
                </q-td>
            </template>

            <template #body-cell-expiresAt="props">
                <q-td :props="props">
                    <template v-if="isActive(props.row)">
                        <div>
                            {{ formatDay(new Date(props.row.expiresAt)) }}
                        </div>
                        <div
                            class="personal-keys__secondary"
                            :class="{
                                'personal-keys__soon': expiresSoon(props.row),
                            }"
                        >
                            {{ daysLeftLabel(props.row) }}
                        </div>
                    </template>
                    <template v-else>
                        <div>{{ statusLabel(props.row) }}</div>
                        <div class="personal-keys__secondary">
                            {{ inactiveSince(props.row) }}
                        </div>
                    </template>
                </q-td>
            </template>

            <template #body-cell-lastUsedAt="props">
                <q-td :props="props">
                    <span
                        :class="{
                            'personal-keys__secondary': !props.row.lastUsedAt,
                        }"
                        >{{ lastUsedLabel(props.row) }}</span
                    >
                    <q-tooltip v-if="props.row.lastUsedAt">{{
                        lastUsedDetails(props.row)
                    }}</q-tooltip>
                </q-td>
            </template>

            <template #body-cell-menu="props">
                <q-td :props="props" auto-width>
                    <key-menu
                        :api-key="props.row"
                        @activity="() => openActivity(props.row)"
                        @rename="() => openRename(props.row)"
                        @regenerate="() => openRegenerate(props.row)"
                        @revoke="() => confirmRevoke(props.row)"
                    />
                </q-td>
            </template>

            <template #item="props">
                <div class="col-12 q-pb-sm">
                    <q-card flat bordered>
                        <q-card-section
                            class="personal-keys__card"
                            :class="rowClass(props.row)"
                        >
                            <div>
                                <div class="text-weight-medium">
                                    {{ props.row.name }}
                                </div>
                                <code class="personal-keys__hint">{{
                                    props.row.displayHint
                                }}</code>
                                <div class="personal-keys__secondary">
                                    {{ apiKeySummary(props.row) }}
                                </div>
                                <div class="personal-keys__secondary">
                                    <span
                                        v-if="expiresSoon(props.row)"
                                        class="personal-keys__soon"
                                        >Expires
                                        {{ daysLeftLabel(props.row) }} ·
                                    </span>
                                    {{ cardLastUsed(props.row) }}
                                </div>
                            </div>
                            <key-menu
                                :api-key="props.row"
                                @activity="() => openActivity(props.row)"
                                @rename="() => openRename(props.row)"
                                @regenerate="() => openRegenerate(props.row)"
                                @revoke="() => confirmRevoke(props.row)"
                            />
                        </q-card-section>
                    </q-card>
                </div>
            </template>
        </app-table>

        <api-key-activity-drawer
            :api-key="activityKey"
            @close="closeActivity"
        />
    </div>
</template>

<script setup lang="ts">
import type {
    CreatedPersonalApiKeyDto,
    PersonalApiKeyDto,
} from '@kleinkram/api-dto/types/user/personal-api-key.dto';
import { PersonalApiKeyStatus } from '@kleinkram/shared';
import {
    keepPreviousData,
    useQuery,
    useQueryClient,
} from '@tanstack/vue-query';
import AppTable from 'components/common/app-table.vue';
import ApiKeyActivityDrawer from 'components/user-profile/api-key-activity-drawer.vue';
import KeyMenu from 'components/user-profile/personal-key-menu.vue';
import { formatDistanceToNow } from 'date-fns';
import type { QTable, QTableColumn } from 'quasar';
import { Dialog, useQuasar } from 'quasar';
import ConfirmDialog from 'src/dialogs/confirm-dialog.vue';
import CreateApiKeyDialog from 'src/dialogs/create-api-key-dialog.vue';
import RenameApiKeyDialog from 'src/dialogs/rename-api-key-dialog.vue';
import {
    API_KEY_EXPIRES_SOON_DAYS,
    apiKeyAccessEntries,
    apiKeyAccessLabel,
    apiKeyDaysLeft,
    apiKeyRightsLabel,
    apiKeySummary,
} from 'src/services/api-key-labels';
import { formatDate, formatDay } from 'src/services/date-formating';
import { notify } from 'src/services/notify';
import {
    getPersonalApiKeys,
    revokePersonalApiKey,
} from 'src/services/queries/api-key';
import { computed, ref } from 'vue';

const $q = useQuasar();
const queryClient = useQueryClient();

type Pagination = NonNullable<QTable['pagination']>;
const page = ref({ page: 1, rowsPerPage: 10 });

const { data, isLoading, isError } = useQuery({
    queryKey: computed(() => [
        'personal-api-keys',
        page.value.page,
        page.value.rowsPerPage,
    ]),
    queryFn: () =>
        getPersonalApiKeys(
            page.value.rowsPerPage,
            (page.value.page - 1) * page.value.rowsPerPage,
        ),
    placeholderData: keepPreviousData,
});

const keys = computed(() => data.value?.data ?? []);

const pagination = computed<Pagination>({
    get: () => ({
        ...page.value,
        rowsNumber: data.value?.count ?? 0,
    }),
    set: (value) => {
        page.value = {
            page: value.page ?? 1,
            rowsPerPage: value.rowsPerPage ?? 10,
        };
    },
});

const onRequest = (request: { pagination: Pagination }): void => {
    pagination.value = request.pagination;
};

const refresh = (): Promise<void> =>
    queryClient.invalidateQueries({ queryKey: ['personal-api-keys'] });

const isActive = (key: PersonalApiKeyDto): boolean =>
    key.status === PersonalApiKeyStatus.ACTIVE;

/** The key just created or regenerated, pointed out once in the list. */
const highlighted = ref<string>();
const HIGHLIGHT_MS = 2000;
const highlight = (key: PersonalApiKeyDto): void => {
    highlighted.value = key.uuid;
    setTimeout(() => {
        if (highlighted.value === key.uuid) highlighted.value = undefined;
    }, HIGHLIGHT_MS);
};

const rowClass = (key: PersonalApiKeyDto): string => {
    if (!isActive(key)) return 'personal-keys__row--inactive';
    return key.uuid === highlighted.value ? 'personal-keys__row--new' : '';
};

const statusLabel = (key: PersonalApiKeyDto): string =>
    key.status === PersonalApiKeyStatus.REVOKED ? 'Revoked' : 'Expired';

/** The date a key stopped working. */
const inactiveSince = (key: PersonalApiKeyDto): string =>
    formatDay(
        new Date(
            key.status === PersonalApiKeyStatus.REVOKED && key.revokedAt
                ? key.revokedAt
                : key.expiresAt,
        ),
    );

const expiresSoon = (key: PersonalApiKeyDto): boolean =>
    isActive(key) && apiKeyDaysLeft(key) <= API_KEY_EXPIRES_SOON_DAYS;

const daysLeftLabel = (key: PersonalApiKeyDto): string => {
    const days = apiKeyDaysLeft(key);
    if (days <= 0) return 'today';
    if (days === 1) return 'tomorrow';
    return `in ${days.toString()} days`;
};

/** The first two entries; the rest go into "+N more". */
const ACCESS_SHOWN = 2;
const accessHead = (key: PersonalApiKeyDto): string => {
    const entries = apiKeyAccessEntries(key);
    if (entries.length === 0) return 'Nothing (deleted)';
    return entries.slice(0, ACCESS_SHOWN).join(', ');
};
const accessMore = (key: PersonalApiKeyDto): number =>
    Math.max(0, apiKeyAccessEntries(key).length - ACCESS_SHOWN);

const lastUsedLabel = (key: PersonalApiKeyDto): string =>
    key.lastUsedAt
        ? formatDistanceToNow(new Date(key.lastUsedAt), { addSuffix: true })
        : 'Never';

const cardLastUsed = (key: PersonalApiKeyDto): string =>
    key.lastUsedAt ? `Last used ${lastUsedLabel(key)}` : 'Never used';

const lastUsedDetails = (key: PersonalApiKeyDto): string =>
    [
        key.lastUsedAt ? formatDate(new Date(key.lastUsedAt)) : undefined,
        key.lastUsedIp,
        key.lastUsedClient ? `client ${key.lastUsedClient}` : undefined,
    ]
        .filter(Boolean)
        .join(' · ');

const visibleColumns = computed<string[] | undefined>(() =>
    $q.screen.lt.md ? ['name', 'rights', 'expiresAt', 'menu'] : undefined,
);

const columns: QTableColumn<PersonalApiKeyDto>[] = [
    { name: 'name', label: 'Name', field: 'name', align: 'left' },
    { name: 'access', label: 'Access', field: 'uuid', align: 'left' },
    {
        name: 'rights',
        label: 'Permission',
        field: (row) => apiKeyRightsLabel(row),
        align: 'left',
    },
    {
        name: 'expiresAt',
        label: 'Expires',
        field: 'expiresAt',
        align: 'left',
    },
    {
        name: 'lastUsedAt',
        label: 'Last used',
        field: 'lastUsedAt',
        align: 'left',
    },
    { name: 'menu', label: '', field: 'uuid', align: 'right' },
];

const activityKey = ref<PersonalApiKeyDto | undefined>(undefined);
const openActivity = (key: PersonalApiKeyDto): void => {
    activityKey.value = key;
};
const closeActivity = (): void => {
    activityKey.value = undefined;
};

const takenNames = computed(() =>
    keys.value.filter((key) => isActive(key)).map((key) => key.name),
);

const openKeyDialog = (regenerate?: PersonalApiKeyDto): void => {
    Dialog.create({
        component: CreateApiKeyDialog,
        componentProps: { regenerate, takenNames: takenNames.value },
    })
        .onOk((created?: CreatedPersonalApiKeyDto) => {
            if (created) highlight(created.apiKey);
        })
        .onDismiss(() => {
            void refresh();
        });
};

const openCreate = (): void => {
    openKeyDialog();
};

const openRegenerate = (key: PersonalApiKeyDto): void => {
    openKeyDialog(key);
};

const openRename = (key: PersonalApiKeyDto): void => {
    Dialog.create({
        component: RenameApiKeyDialog,
        componentProps: { apiKey: key },
    }).onOk(() => {
        void refresh();
    });
};

const confirmRevoke = (key: PersonalApiKeyDto): void => {
    Dialog.create({
        component: ConfirmDialog,
        componentProps: {
            title: 'Revoke API key',
            subtitle: key.name,
            message: [
                key.lastUsedAt
                    ? `Last used ${lastUsedLabel(key)}.`
                    : 'This key was never used.',
                'Scripts that use it stop working at once. This cannot be undone.',
            ].join(' '),
            okLabel: 'Revoke key',
            danger: true,
            action: () => revokePersonalApiKey(key.uuid),
        },
    }).onOk(() => {
        notify.success(`Revoked ${key.name}`);
        void refresh();
    });
};
</script>

<style scoped>
.personal-keys {
    display: flex;
    flex-direction: column;
    gap: 16px;
}

.personal-keys__intro {
    align-items: flex-start;
    display: flex;
    flex-wrap: wrap;
    gap: 16px;
    justify-content: space-between;
}

.personal-keys__intro p {
    color: #525252;
    margin: 0;
    max-width: 640px;
}

.personal-keys__intro code {
    background: #f4f4f4;
    font-size: 12px;
    padding: 1px 4px;
}

.personal-keys__hint {
    color: #6f6f6f;
    font-size: 12px;
}

.personal-keys__secondary {
    color: #6f6f6f;
    font-size: 12px;
}

/* the whole row fades, so no single column reads as still active */
:deep(.personal-keys__row--inactive) td,
.personal-keys__row--inactive {
    color: #8d8d8d;
}

/* attention motion: one short fade, so the eye finds the new row */
:deep(.personal-keys__row--new) td,
.personal-keys__row--new {
    animation: personal-keys-new 1.6s ease-out;
}

@keyframes personal-keys-new {
    0%,
    40% {
        background: #d0e2ff;
    }

    100% {
        background: transparent;
    }
}

.personal-keys__soon {
    color: #8e6a00;
}

.personal-keys__more {
    color: #0f62fe;
    cursor: default;
    white-space: nowrap;
}

.personal-keys__empty {
    align-items: center;
    color: #525252;
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin: auto;
    padding: 32px;
    text-align: center;
}

.personal-keys__card {
    align-items: flex-start;
    display: flex;
    justify-content: space-between;
}
</style>
