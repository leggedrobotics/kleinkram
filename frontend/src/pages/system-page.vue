<template>
    <div>
        <title-section title="System">
            <template v-if="isAdmin" #tabs>
                <q-tabs
                    v-model="tab"
                    align="left"
                    active-color="primary"
                    dense
                    class="text-grey"
                >
                    <q-tab
                        name="overview"
                        label="Overview"
                        style="color: #222"
                    />
                    <q-tab
                        v-for="adminTab in ADMIN_TABS"
                        :key="adminTab.name"
                        :name="adminTab.name"
                        style="color: #222"
                    >
                        <div class="row items-center no-wrap q-gutter-x-xs">
                            <span class="q-tab__label">{{
                                adminTab.label
                            }}</span>
                            <q-badge
                                color="grey-3"
                                text-color="grey-8"
                                label="Admin"
                                class="system-page__admin-badge"
                            />
                        </div>
                    </q-tab>
                </q-tabs>
            </template>
        </title-section>

        <q-banner v-if="isError" class="q-mt-lg bg-white" rounded>
            <template #avatar>
                <q-icon name="sym_o_error" color="negative" />
            </template>
            Could not check your permissions for this page.
            <template #action>
                <q-btn flat no-caps label="Try again" @click="retry" />
            </template>
        </q-banner>

        <template v-else-if="canView">
            <template v-if="tab === 'overview'">
                <storage-insights class="q-mt-lg" />

                <div class="q-mt-lg q-mb-lg system-grid">
                    <system-running-actions class="system-grid__actions" />
                    <system-worker-list class="system-grid__workers" />
                </div>
            </template>
            <system-settings-panel
                v-else-if="tab === 'settings'"
                class="q-my-lg"
            />
            <system-maintenance
                v-else-if="tab === 'maintenance'"
                class="q-my-lg"
            />
            <system-audit-log v-else-if="tab === 'audit'" class="q-my-lg" />
        </template>
    </div>
</template>

<script setup lang="ts">
import { UserRole } from '@kleinkram/shared';
import StorageInsights from 'components/system/storage-insights.vue';
import SystemAuditLog from 'components/system/system-audit-log.vue';
import SystemMaintenance from 'components/system/system-maintenance.vue';
import SystemRunningActions from 'components/system/system-running-actions.vue';
import SystemSettingsPanel from 'components/system/system-settings-panel.vue';
import SystemWorkerList from 'components/system/system-worker-list.vue';
import TitleSection from 'components/title-section.vue';
import { canCreateProject, usePermissionsQuery } from 'src/hooks/query-hooks';
import ROUTES from 'src/router/routes';
import { computed, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

const router = useRouter();
const route = useRoute();
const {
    data: permissions,
    isSuccess,
    isError,
    refetch,
} = usePermissionsQuery();

/**
 * Storage, workers and running actions describe the shared infrastructure.
 * Only users who may create projects (admins and members of an affiliation
 * group) see them; the backend answers 403 to everyone else.
 */
const canView = computed(() => canCreateProject(permissions.value));
/** Settings, maintenance and the audit log are for admins only. */
const isAdmin = computed(() => permissions.value?.role === UserRole.ADMIN);

const ADMIN_TABS = [
    { name: 'settings', label: 'Settings' },
    { name: 'maintenance', label: 'Maintenance' },
    { name: 'audit', label: 'Audit log' },
];

// The tab lives in the URL, so a link can open the audit log directly.
const tab = computed({
    get: () =>
        isAdmin.value &&
        ADMIN_TABS.some((adminTab) => adminTab.name === route.query.tab)
            ? (route.query.tab as string)
            : 'overview',
    set: (name: string) => {
        void router.replace({
            query: {
                ...route.query,
                tab: name === 'overview' ? undefined : name,
            },
        });
    },
});

const retry = async (): Promise<void> => {
    await refetch();
};

// only a successful answer that denies access leads to the 403 page; a failed
// request shows the banner above instead
watch(
    [isSuccess, canView],
    async ([succeeded, allowed]) => {
        if (!succeeded || allowed) return;
        await router.replace({
            path: ROUTES.ERROR_403.path,
            query: {
                message:
                    'The System page is only available to members of an affiliation group.',
            },
        });
    },
    { immediate: true },
);
</script>

<style scoped>
/* Below the storage section: the running actions and the workers, each the
 * full width of the page. */
.system-grid {
    display: flex;
    flex-direction: column;
    width: 100%;
    gap: 16px;
}

.system-grid > * {
    min-width: 0;
}

@media (min-width: 600px) {
    .system-grid {
        gap: 24px;
    }

    .system-grid__actions {
        height: 350px;
    }
}

.system-page__admin-badge {
    font-size: 0.6875rem;
    padding: 2px 4px;
}
</style>
