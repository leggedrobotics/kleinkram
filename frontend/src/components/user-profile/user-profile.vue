<template>
    <template v-if="user">
        <title-section title="">
            <template #subtitle>
                <UserProfileBanner />
            </template>
            <template #tabs>
                <q-tabs
                    v-model="tab"
                    dense
                    class="text-grey"
                    align="left"
                    active-color="primary"
                >
                    <q-tab
                        v-for="(label, name) in TAB_LABELS"
                        :key="name"
                        :name="name"
                        :label="label"
                        style="color: #222"
                    />
                </q-tabs>
            </template>
        </title-section>
        <h4 :class="$q.screen.xs ? 'text-h5 q-mt-md q-mb-sm' : ''">
            {{ TAB_LABELS[tab] }}
        </h4>
        <q-tab-panels
            v-model="tab"
            :class="$q.screen.xs ? 'q-mt-md' : 'q-mt-lg'"
            style="background: transparent"
        >
            <q-tab-panel name="details">
                <user-profile-details />
            </q-tab-panel>
            <q-tab-panel name="projects">
                <explorer-page-project-table scope="mine" />
            </q-tab-panel>
            <q-tab-panel name="sessions">
                <user-profile-sessions />
                <h5 class="q-mt-xl q-mb-sm">Recent sign-ins</h5>
                <user-profile-sign-ins />
            </q-tab-panel>
            <q-tab-panel name="api-keys">
                <user-profile-personal-keys />
                <h5 class="q-mt-xl q-mb-sm">Action keys</h5>
                <p class="action-keys__intro">
                    Kleinkram creates a key for each action run. It reaches the
                    action's mission and stops working when the run ends.
                </p>
                <user-profile-api-keys />
            </q-tab-panel>
        </q-tab-panels>
    </template>
    <template v-else>
        <div class="row flex-center">
            <q-spinner-gears size="100px" />
        </div>
    </template>
</template>

<script setup lang="ts">
import ExplorerPageProjectTable from 'components/explorer-page/explorer-page-project-table.vue';
import TitleSection from 'components/title-section.vue';
import UserProfileApiKeys from 'components/user-profile/user-profile-api-keys.vue';
import UserProfileBanner from 'components/user-profile/user-profile-banner.vue';
import UserProfileDetails from 'components/user-profile/user-profile-details.vue';
import UserProfilePersonalKeys from 'components/user-profile/user-profile-personal-keys.vue';
import UserProfileSessions from 'components/user-profile/user-profile-sessions.vue';
import UserProfileSignIns from 'components/user-profile/user-profile-sign-ins.vue';
import { useRouteTab } from 'src/composables/use-route-tab';
import { useUser } from 'src/hooks/query-hooks';
import 'vue-json-pretty/lib/styles.css';

const { data: user } = useUser();

const TAB_LABELS = {
    details: 'Details',
    projects: 'Projects',
    sessions: 'Sessions',
    // eslint-disable-next-line @typescript-eslint/naming-convention
    'api-keys': 'API keys',
} as const;
const { tab } = useRouteTab(
    Object.keys(TAB_LABELS) as (keyof typeof TAB_LABELS)[],
    'details',
    // the projects table keeps its page and sorting in the query
    { dropOnSwitch: ['page', 'rowsPerPage', 'sortBy', 'descending'] },
);
</script>

<style scoped>
.action-keys__intro {
    color: #525252;
    max-width: 640px;
}
</style>
