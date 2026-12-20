<template>
    <div class="column q-gutter-y-lg">
        <section class="system-panel">
            <header class="system-panel__header">
                <h2 class="system-panel__title">Instance settings</h2>
                <div class="system-panel__subtitle">
                    Apply to every project on this instance. Changes show up in
                    the audit log.
                </div>
            </header>
            <div class="system-panel__body">
                <setting-toggle
                    :model-value="settings?.foxglovePreviewEnabled ?? true"
                    label="Foxglove preview"
                    name="foxglovePreviewEnabled"
                    :disable="!settings || isPending"
                    @update:model-value="setFoxglovePreview"
                >
                    Preview tab in missions. Projects can also turn it off.
                    Foxglove links stay available.
                </setting-toggle>
                <div v-if="settings?.lichtblickUrl" class="preview-viewers">
                    <div class="preview-viewers__text">
                        <div class="preview-viewers__label">
                            Preview viewers
                        </div>
                        <div class="preview-viewers__description">
                            Viewers the Preview tab offers. With both, each user
                            picks one; the choice is remembered in their
                            browser.
                        </div>
                    </div>
                    <q-btn-toggle
                        :model-value="settings.previewViewers"
                        :options="viewerOptions"
                        :disable="isPending"
                        unelevated
                        no-caps
                        dense
                        toggle-color="primary"
                        color="grey-3"
                        text-color="grey-9"
                        @update:model-value="setPreviewViewers"
                    />
                </div>
            </div>
        </section>

        <section class="system-panel">
            <header class="system-panel__header row items-start no-wrap">
                <div class="col">
                    <h2 class="system-panel__title">Access group config</h2>
                    <div class="system-panel__subtitle">
                        Read when the API starts. To change it, edit the file
                        and restart the API.
                    </div>
                </div>
                <q-chip
                    dense
                    square
                    icon="sym_o_lock"
                    color="grey-3"
                    text-color="grey-8"
                    class="q-ma-none text-weight-medium"
                >
                    Read only
                </q-chip>
            </header>

            <div v-if="isError" class="system-panel__body text-grey-8">
                Could not load the config: {{ getErrorMessage(error) }}
            </div>
            <q-skeleton
                v-else-if="!config"
                height="160px"
                class="q-ma-md"
                square
            />
            <div v-else class="system-panel__body">
                <div class="config-path row items-center no-wrap">
                    <q-icon name="sym_o_description" size="18px" />
                    <code class="ellipsis">{{ config.path }}</code>
                </div>

                <h3 class="system-panel__heading">Email domains</h3>
                <p class="system-panel__hint">
                    Users who sign in with an address of the domain join these
                    affiliation groups. Where a Google Workspace domain is set,
                    only Google accounts managed by that organization do.
                </p>
                <app-table
                    table-id="system-access-config-domains"
                    flat
                    bordered
                    dense
                    :rows="config.domains"
                    :columns="domainColumns"
                    row-key="domain"
                    no-data-label="No domains are listed"
                >
                    <template #body-cell-groups="props">
                        <q-td :props="props">
                            <q-chip
                                v-for="uuid in props.row.groupUuids"
                                :key="uuid"
                                dense
                                square
                                clickable
                                color="blue-1"
                                text-color="primary"
                                class="q-ml-none"
                                @click="() => openGroup(uuid)"
                            >
                                {{ groupName(uuid) }}
                            </q-chip>
                        </q-td>
                    </template>
                </app-table>

                <h3 class="system-panel__heading">Affiliation groups</h3>
                <p class="system-panel__hint">
                    Rights each group gets on projects created after the group.
                </p>
                <app-table
                    table-id="system-access-config-groups"
                    flat
                    bordered
                    dense
                    :rows="config.groups"
                    :columns="groupColumns"
                    row-key="uuid"
                    no-data-label="No groups are listed"
                >
                    <template #body-cell-name="props">
                        <q-td :props="props">
                            <router-link
                                :to="groupRoute(props.row.uuid)"
                                class="text-primary"
                            >
                                {{ props.row.name }}
                            </router-link>
                        </q-td>
                    </template>
                </app-table>

                <setting-toggle
                    :model-value="config.allowExternalUsers"
                    label="External users"
                    name="allowExternalUsers"
                    disable
                    class="q-mt-md"
                >
                    {{
                        config.allowExternalUsers
                            ? 'Users from other domains can sign in.'
                            : 'Only users from the listed domains can sign in.'
                    }}
                </setting-toggle>

                <div class="row q-gutter-sm q-mt-sm">
                    <q-btn
                        flat
                        no-caps
                        class="button-border"
                        :icon="showJson ? 'sym_o_expand_less' : 'sym_o_code'"
                        :label="showJson ? 'Hide JSON' : 'Show JSON'"
                        @click="toggleJson"
                    />
                    <q-btn
                        flat
                        no-caps
                        class="button-border"
                        icon="sym_o_content_copy"
                        label="Copy JSON"
                        @click="copyJson"
                    />
                </div>
                <pre v-if="showJson" class="config-json">{{ config.json }}</pre>
            </div>
        </section>
    </div>
</template>

<script setup lang="ts">
import type { AccessConfigDomainDto } from '@kleinkram/api-dto/types/access-config.dto';
import type { SystemSettingsDto } from '@kleinkram/api-dto/types/system-settings.dto';
import { PreviewViewers, type AccessGroupRights } from '@kleinkram/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/vue-query';
import AppTable from 'components/common/app-table.vue';
import SettingToggle from 'components/common/setting-toggle.vue';
import { copyToClipboard, type QTableColumn } from 'quasar';
import {
    SYSTEM_SETTINGS_QUERY_KEY,
    useSystemSettings,
} from 'src/composables/use-foxglove-preview';
import { getErrorMessage } from 'src/services/error-handling';
import { accessGroupRightsMap } from 'src/services/generic';
import { updateSystemSettings } from 'src/services/mutations/system';
import { notify } from 'src/services/notify';
import { PREVIEW_VIEWER_LABELS } from 'src/services/preview-viewers';
import { getAccessConfig } from 'src/services/queries/system';
import { ref } from 'vue';
import { useRouter, type RouteLocationRaw } from 'vue-router';

const router = useRouter();
const queryClient = useQueryClient();
const { data: settings } = useSystemSettings();

const { mutate, isPending } = useMutation({
    mutationFn: updateSystemSettings,
    onSuccess: (updated: SystemSettingsDto) => {
        queryClient.setQueryData(SYSTEM_SETTINGS_QUERY_KEY, updated);
        // the change is in the audit log now
        void queryClient.invalidateQueries({ queryKey: ['systemAuditLog'] });
    },
    onError: (error: unknown) => {
        notify.error(`Could not save the setting: ${getErrorMessage(error)}`);
    },
});

function setFoxglovePreview(value: boolean): void {
    mutate({ foxglovePreviewEnabled: value });
}

const viewerOptions = [
    PreviewViewers.FOXGLOVE,
    PreviewViewers.LICHTBLICK,
    PreviewViewers.BOTH,
].map((value) => ({
    value,
    label:
        value === PreviewViewers.BOTH ? 'Both' : PREVIEW_VIEWER_LABELS[value],
}));

function setPreviewViewers(value: PreviewViewers): void {
    mutate({ previewViewers: value });
}

const {
    data: config,
    isError,
    error,
} = useQuery({
    queryKey: ['accessConfig'],
    queryFn: getAccessConfig,
    // the file only changes with a restart of the API
    staleTime: Infinity,
});

const showJson = ref(false);
const toggleJson = (): void => {
    showJson.value = !showJson.value;
};

const groupName = (uuid: string): string =>
    config.value?.groups.find((group) => group.uuid === uuid)?.name ?? uuid;

const groupRoute = (uuid: string): RouteLocationRaw => ({
    name: 'AccessGroupDetailPage',
    params: { uuid },
});

const openGroup = (uuid: string): void => {
    void router.push(groupRoute(uuid));
};

const domainColumns: QTableColumn<AccessConfigDomainDto>[] = [
    {
        name: 'domain',
        label: 'Email domain',
        field: 'domain',
        align: 'left',
        format: (domain: string) => `@${domain}`,
    },
    {
        name: 'googleHostedDomain',
        label: 'Google Workspace domain',
        field: 'googleHostedDomain',
        align: 'left',
        format: (hostedDomain?: string) => hostedDomain ?? 'Any account',
    },
    { name: 'groups', label: 'Joins', field: 'groupUuids', align: 'left' },
];

const groupColumns: QTableColumn[] = [
    { name: 'name', label: 'Group', field: 'name', align: 'left' },
    {
        name: 'rights',
        label: 'Rights on new projects',
        field: 'rights',
        align: 'left',
        format: (rights: AccessGroupRights) => accessGroupRightsMap[rights],
    },
];

async function copyJson(): Promise<void> {
    if (!config.value) return;
    await copyToClipboard(config.value.json);
    notify.success('Copied the access group config');
}
</script>

<style scoped>
.preview-viewers {
    display: flex;
    align-items: flex-start;
    gap: 16px;
    padding: 12px 0;
    border-top: 1px solid #e0e0e0;
}

.preview-viewers__text {
    flex: 1;
    min-width: 0;
}

.preview-viewers__label {
    font-size: 0.875rem;
    font-weight: 500;
    line-height: 1.25rem;
}

.preview-viewers__description {
    font-size: 0.8125rem;
    line-height: 1.125rem;
    color: #6f6f6f;
    margin-top: 2px;
}

.system-panel {
    background: white;
    border: 1px solid #e0e0e0;
}

.system-panel__header {
    padding: 16px;
    border-bottom: 1px solid #e0e0e0;
    gap: 16px;
}

.system-panel__title {
    margin: 0;
    font-size: 1rem;
    font-weight: 600;
    line-height: 1.5rem;
}

.system-panel__subtitle,
.system-panel__hint {
    font-size: 0.8125rem;
    color: #6f6f6f;
}

.system-panel__body {
    padding: 4px 16px 16px;
}

.system-panel__heading {
    margin: 20px 0 0;
    font-size: 0.875rem;
    font-weight: 600;
    line-height: 1.25rem;
}

.system-panel__hint {
    margin: 2px 0 8px;
}

.config-path {
    gap: 8px;
    margin-top: 12px;
    padding: 8px 12px;
    background: #f4f4f4;
    color: #525252;
    font-size: 0.8125rem;
}

.config-json {
    margin: 12px 0 0;
    padding: 12px;
    max-height: 400px;
    overflow: auto;
    background: #f4f4f4;
    font-size: 0.75rem;
    line-height: 1.125rem;
}
</style>
