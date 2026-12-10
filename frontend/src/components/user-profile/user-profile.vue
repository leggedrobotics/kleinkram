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
                    <q-tab name="Details" label="Details" style="color: #222" />
                    <q-tab
                        name="Projects"
                        label="Projects"
                        style="color: #222"
                    />
                    <q-tab
                        name="Sessions"
                        label="Sessions"
                        style="color: #222"
                    />
                    <q-tab
                        name="API keys"
                        label="API keys"
                        style="color: #222"
                    />
                </q-tabs>
            </template>
        </title-section>
        <h4 :class="$q.screen.xs ? 'text-h5 q-mt-md q-mb-sm' : ''">
            {{ tab }}
        </h4>
        <q-tab-panels
            v-model="tab"
            :class="$q.screen.xs ? 'q-mt-md' : 'q-mt-lg'"
            style="background: transparent"
        >
            <q-tab-panel name="Details">
                <user-profile-details />
            </q-tab-panel>
            <q-tab-panel name="Projects">
                <explorer-page-project-table
                    :url-handler="handler"
                    scope="mine"
                />
            </q-tab-panel>
            <q-tab-panel name="Sessions">
                <user-profile-sessions />
            </q-tab-panel>
            <q-tab-panel name="API keys">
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
import { useHandler, useUser } from 'src/hooks/query-hooks';
import { ref } from 'vue';
import 'vue-json-pretty/lib/styles.css';

const { data: user } = useUser();
const tab = ref('Details');

const handler = useHandler();

// we need to set the creator.uuid search param in order to fetch the correct projects

// eslint-disable-next-line @typescript-eslint/naming-convention
handler.value.searchParams = { 'creator.uuid': user.value?.uuid ?? '' };
</script>

<style scoped>
.action-keys__intro {
    color: #525252;
    max-width: 640px;
}
</style>
